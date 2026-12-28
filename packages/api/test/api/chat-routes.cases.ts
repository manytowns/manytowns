import { createHmac, randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import Fastify from "fastify";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { eq, inArray, schema, sql } from "@manytowns/db";
import { buildApp } from "../../src/app.ts";
import { parseAttestedEmit, parseAttestedIc } from "../../src/chat/rp-events.ts";
import { createWhisperEscrowService, whisperThreadKey } from "../../src/chat/whisper-escrow.ts";
import { createPlayerManagementService } from "../../src/player-management/service.ts";
import { PLAYER_NPC_CONFIRMATION, platformPlayerKey } from "../../src/player-management/types.ts";
import { createConductReportService } from "../../src/reports/conduct-service.ts";
import { reportRateLimitActorKey } from "../../src/reports/report-rate-limit.ts";
import { signRoomToken } from "../../src/room-token.ts";
import { registerChatRoutes } from "../../src/routes/chat.ts";
import { app, config, db } from "../support/api-harness.ts";

const personaEmail = "chat-persona@example.test";
const personaName = "Marrow Finch";
const personaRoom = "maps/demo/mainstreet.wam";

export function registerChatRouteCases() {
  describe("chat HTTP routes", () => {
    let validRoomToken: string;
    let personaPlayerId: string;

    beforeAll(async () => {
      const [player] = await db
        .insert(schema.players)
        .values({
          authentikSub: "chat-persona-sub",
          email: personaEmail,
          displayName: "Chat Persona Account",
        })
        .returning();
      personaPlayerId = player!.id;
      const [character] = await db
        .insert(schema.characters)
        .values({
          playerId: player!.id,
          name: personaName,
        })
        .returning();
      await db.insert(schema.playerCharacterSelections).values({
        playerId: player!.id,
        characterId: character!.id,
      });
      validRoomToken = signRoomToken(personaEmail, config.roomTokenSecret, Date.now(), undefined, {
        roomId: personaRoom,
      });
    });

    it("resolves the selected persona from a valid room token without forward-auth headers", async () => {
      const response = await app.inject({
        method: "GET",
        url: "/chat/persona.json",
        headers: { "x-room-token": validRoomToken },
      });

      expect(response.statusCode).toBe(200);
      expect(response.headers["cache-control"]).toBe("no-store");
      expect(response.json()).toMatchObject({
        name: personaName,
        authenticated: true,
        canEmit: false,
        emitVerification: {
          v: 1,
          algorithm: "ES256",
          keyId: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/u),
          publicKeyJwk: {
            kty: "EC",
            crv: "P-256",
            x: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/u),
            y: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/u),
          },
        },
      });
      expect(response.json().emitVerification.publicKeyJwk.d).toBeUndefined();
    });

    it("never turns GET persona into a target UUID or role oracle", async () => {
      const response = await app.inject({
        method: "GET",
        url: "/chat/persona.json?playerUuid=forged-unknown-sub",
        headers: { "x-room-token": validRoomToken },
      });

      expect(response.statusCode).toBe(200);
      expect(response.json()).toMatchObject({
        name: personaName,
        authenticated: true,
        canEmit: false,
      });
      expect(response.json()).not.toHaveProperty("known");
      expect(
        await db.query.players.findFirst({
          where: eq(schema.players.authentikSub, "forged-unknown-sub"),
        }),
      ).toBeUndefined();
    });

    it("returns only NPCs active in the token-derived room", async () => {
      const fixtureId = randomUUID();
      const roomPath = `maps/test/npc-route-${fixtureId}.wam`;
      const otherRoomPath = `maps/test/npc-route-other-${fixtureId}.wam`;
      const keys = {
        always: `test-npc-${fixtureId}-always`,
        otherRoom: `test-npc-${fixtureId}-other-room`,
        disabled: `test-npc-${fixtureId}-disabled`,
        active: `test-npc-${fixtureId}-active`,
        expired: `test-npc-${fixtureId}-expired`,
        future: `test-npc-${fixtureId}-future`,
        timezoneLess: `test-npc-${fixtureId}-timezone-less`,
        dailyActive: `test-npc-${fixtureId}-daily-active`,
        dailyInactive: `test-npc-${fixtureId}-daily-inactive`,
        summoned: `test-npc-${fixtureId}-summoned`,
      };
      const now = new Date("2026-01-15T23:30:00.000Z");
      const iso = (offsetMs: number) => new Date(now.valueOf() + offsetMs).toISOString();
      const areaName = (suffix: string) => `test-npc-area-${fixtureId}-${suffix}`;
      const lines = (text: string) => [{ text }];
      const npcApp = Fastify({ logger: false });
      registerChatRoutes(npcApp, config, db, async () => null, {
        npcNow: () => now,
        oocRateLimits: { consume: async () => ({ allowed: true }) },
      });

      try {
        await npcApp.ready();
        await db.insert(schema.npcs).values([
          {
            key: keys.always,
            displayName: "Always Guide",
            roomPath,
            areaName: areaName("always"),
            lines: lines("Always present."),
            lifecycle: "always",
            enabled: true,
          },
          {
            key: keys.otherRoom,
            displayName: "Other Room Guide",
            roomPath: otherRoomPath,
            areaName: areaName("other-room"),
            lines: lines("Must remain private to the other room."),
            lifecycle: "always",
            enabled: true,
          },
          {
            key: keys.disabled,
            displayName: "Disabled Guide",
            roomPath,
            areaName: areaName("disabled"),
            lines: lines("Disabled."),
            lifecycle: "always",
            enabled: false,
          },
          {
            key: keys.active,
            displayName: "Scheduled Guide",
            roomPath,
            areaName: areaName("active"),
            lines: lines("The window is active."),
            lifecycle: "scheduled",
            scheduleWindow: {
              startsAt: iso(-60_000).replace(/\.\d{3}Z$/u, "Z"),
              endsAt: iso(60_000).replace(/Z$/u, "+00:00"),
            },
            enabled: true,
          },
          {
            key: keys.expired,
            displayName: "Expired Guide",
            roomPath,
            areaName: areaName("expired"),
            lines: lines("Expired."),
            lifecycle: "scheduled",
            scheduleWindow: { startsAt: iso(-120_000), endsAt: iso(-60_000) },
            enabled: true,
          },
          {
            key: keys.timezoneLess,
            displayName: "Timezone-less Guide",
            roomPath,
            areaName: areaName("timezone-less"),
            lines: lines("A schedule without a zone must fail closed."),
            lifecycle: "scheduled",
            scheduleWindow: {
              startsAt: iso(-60_000).replace(/Z$/u, ""),
              endsAt: iso(60_000).replace(/Z$/u, ""),
            },
            enabled: true,
          },
          {
            key: keys.future,
            displayName: "Future Guide",
            roomPath,
            areaName: areaName("future"),
            lines: lines("Future."),
            lifecycle: "scheduled",
            scheduleWindow: { startsAt: iso(60_000), endsAt: iso(120_000) },
            enabled: true,
          },
          {
            key: keys.dailyActive,
            displayName: "Daily Evening Guide",
            roomPath,
            areaName: areaName("daily-active"),
            lines: lines("The daily window is active."),
            lifecycle: "scheduled",
            scheduleWindow: {
              kind: "daily",
              startTime: "18:00",
              endTime: "20:00",
            },
            enabled: true,
          },
          {
            key: keys.dailyInactive,
            displayName: "Daily Late Guide",
            roomPath,
            areaName: areaName("daily-inactive"),
            lines: lines("The daily window is inactive."),
            lifecycle: "scheduled",
            scheduleWindow: {
              kind: "daily",
              startTime: "20:00",
              endTime: "21:00",
            },
            enabled: true,
          },
          {
            key: keys.summoned,
            displayName: "Summoned Guide",
            roomPath,
            areaName: areaName("summoned"),
            lines: lines("Summoned and enabled."),
            lifecycle: "summoned",
            enabled: true,
          },
        ]);

        const roomToken = signRoomToken(
          personaEmail,
          config.roomTokenSecret,
          Date.now(),
          undefined,
          { roomId: roomPath },
        );
        const response = await npcApp.inject({
          method: "GET",
          url: `/chat/npcs.json?room=${encodeURIComponent(otherRoomPath)}`,
          headers: { origin: "null", "x-room-token": roomToken },
        });

        expect(response.statusCode).toBe(200);
        expect(response.headers["cache-control"]).toBe("private, no-store");
        expect(response.headers["access-control-allow-origin"]).toBe("null");
        expect(response.headers["access-control-allow-methods"]).toBe("GET");
        expect(response.headers["access-control-allow-headers"]).toBe("x-room-token");
        expect(response.headers["access-control-max-age"]).toBe("600");
        expect(response.headers.vary).toContain("Origin");
        expect(response.headers.vary).toContain("x-room-token");
        const payload = response.json() as {
          npcs: Array<{
            key: string;
            displayName: string;
            areaName: string;
            lines: Array<{ text: string }>;
          }>;
        };
        expect(payload.npcs.map((npc) => npc.key).sort()).toEqual(
          [keys.active, keys.always, keys.dailyActive].sort(),
        );
        expect(payload.npcs.find((npc) => npc.key === keys.always)).toEqual({
          key: keys.always,
          displayName: "Always Guide",
          areaName: areaName("always"),
          lines: lines("Always present."),
        });
        for (const npc of payload.npcs) {
          expect(Object.keys(npc).sort()).toEqual(["areaName", "displayName", "key", "lines"]);
        }

        const foreignOrigin = await npcApp.inject({
          method: "GET",
          url: "/chat/npcs.json",
          headers: {
            origin: "https://attacker.example.test",
            "x-room-token": roomToken,
          },
        });
        expect(foreignOrigin.statusCode).toBe(200);
        expect(foreignOrigin.headers["access-control-allow-origin"]).toBeUndefined();
        expect(foreignOrigin.headers["access-control-allow-methods"]).toBeUndefined();
        expect(foreignOrigin.headers["access-control-allow-headers"]).toBeUndefined();
      } finally {
        await npcApp.close();
        await db.delete(schema.npcs).where(inArray(schema.npcs.key, Object.values(keys)));
      }
    });

    it("admits only the opaque map-script origin on NPC preflights", async () => {
      const opaqueOrigin = await app.inject({
        method: "OPTIONS",
        url: "/chat/npcs.json",
        headers: {
          origin: "null",
          "access-control-request-method": "GET",
          "access-control-request-headers": "x-room-token",
        },
      });

      expect(opaqueOrigin.statusCode).toBe(204);
      expect(opaqueOrigin.headers["cache-control"]).toBe("private, no-store");
      expect(opaqueOrigin.headers.vary).toBe("Origin");
      expect(opaqueOrigin.headers["access-control-allow-origin"]).toBe("null");
      expect(opaqueOrigin.headers["access-control-allow-methods"]).toBe("GET");
      expect(opaqueOrigin.headers["access-control-allow-headers"]).toBe("x-room-token");
      expect(opaqueOrigin.headers["access-control-max-age"]).toBe("600");

      const foreignOrigin = await app.inject({
        method: "OPTIONS",
        url: "/chat/npcs.json",
        headers: {
          origin: "https://attacker.example.test",
          "access-control-request-method": "GET",
          "access-control-request-headers": "x-room-token",
        },
      });
      expect(foreignOrigin.statusCode).toBe(204);
      expect(foreignOrigin.headers["cache-control"]).toBe("private, no-store");
      expect(foreignOrigin.headers.vary).toBe("Origin");
      expect(foreignOrigin.headers["access-control-allow-origin"]).toBeUndefined();
      expect(foreignOrigin.headers["access-control-allow-methods"]).toBeUndefined();
      expect(foreignOrigin.headers["access-control-allow-headers"]).toBeUndefined();
    });

    it("returns a private non-cacheable 401 for an unauthenticated NPC request", async () => {
      const response = await app.inject({
        method: "GET",
        url: "/chat/npcs.json?room=maps/millbrook.wam",
      });

      expect(response.statusCode).toBe(401);
      expect(response.headers["cache-control"]).toBe("private, no-store");
      expect(response.headers.vary).toContain("Origin");
      expect(response.headers.vary).toContain("x-room-token");
      expect(response.headers["access-control-allow-origin"]).toBeUndefined();
      expect(response.json()).toEqual({ error: "unauthenticated" });
    });

    it("rejects emit signing for a current nonstaff player", async () => {
      const response = await app.inject({
        method: "POST",
        url: "/chat/persona.json",
        headers: {
          "content-type": "application/json",
          "x-room-token": validRoomToken,
        },
        payload: { body: "The gate opens.", x: 10, y: 20 },
      });

      expect(response.statusCode).toBe(403);
      expect(response.headers["cache-control"]).toBe("private, no-store");
      expect(response.json()).toEqual({ error: "emit_forbidden" });
    });

    it("rejects emit signing when the room token has no server-bound room", async () => {
      const token = signRoomToken(personaEmail, config.roomTokenSecret, Date.now());
      const response = await app.inject({
        method: "POST",
        url: "/chat/persona.json",
        headers: { "content-type": "application/json", "x-room-token": token },
        payload: { body: "The gate opens.", x: 10, y: 20 },
      });

      expect(response.statusCode).toBe(401);
      expect(response.json()).toEqual({ error: "unauthenticated" });
    });

    it("rejects emit signing when the signed room claim is not a canonical room form", async () => {
      await db
        .update(schema.players)
        .set({ isGm: true })
        .where(eq(schema.players.id, personaPlayerId));
      const token = signRoomToken(personaEmail, config.roomTokenSecret, Date.now(), undefined, {
        roomId: "not-a-room",
      });
      try {
        const response = await app.inject({
          method: "POST",
          url: "/chat/persona.json",
          headers: { "content-type": "application/json", "x-room-token": token },
          payload: { body: "Must not render.", x: 10, y: 20 },
        });

        expect(response.statusCode).toBe(401);
        expect(response.json()).toEqual({ error: "unauthenticated" });
      } finally {
        await db
          .update(schema.players)
          .set({ isGm: false })
          .where(eq(schema.players.id, personaPlayerId));
      }
    });

    it("caps emit signing request bodies before authorization work", async () => {
      const response = await app.inject({
        method: "POST",
        url: "/chat/persona.json",
        headers: { "content-type": "application/json" },
        payload: { body: "x".repeat(17 * 1024), x: 10, y: 20 },
      });

      expect(response.statusCode).toBe(413);
    });

    it.each([
      ["staff", { isStaff: true, isGm: false }],
      ["GM", { isStaff: false, isGm: true }],
    ])("signs a server-persona emit for current %s authority", async (_role, authority) => {
      await db.update(schema.players).set(authority).where(eq(schema.players.id, personaPlayerId));
      try {
        const response = await app.inject({
          method: "POST",
          url: "/chat/persona.json",
          headers: {
            "content-type": "application/json",
            "x-room-token": validRoomToken,
          },
          payload: {
            body: "The gate opens.",
            x: 10,
            y: 20,
            persona: { name: "Forged", isStaff: true },
            roomId: "maps/forged.wam",
            proofId: "attacker-chosen-proof",
          },
        });

        expect(response.statusCode).toBe(200);
        expect(response.headers["cache-control"]).toBe("private, no-store");
        expect(response.headers.vary).toContain("x-room-token");
        const wire = parseAttestedEmit(response.json().wire);
        expect(wire).toMatchObject({
          verb: "emit",
          reach: "scene",
          body: "The gate opens.",
          persona: { name: personaName },
          x: 10,
          y: 20,
          proof: {
            roomId: personaRoom,
            algorithm: "ES256",
            keyId: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/u),
            proofId: expect.stringMatching(/^[A-Za-z0-9_-]{16,128}$/u),
          },
        });
        expect(wire?.persona).not.toHaveProperty("isStaff");
        expect(wire?.persona).not.toHaveProperty("isGm");
      } finally {
        await db
          .update(schema.players)
          .set({ isStaff: false, isGm: false })
          .where(eq(schema.players.id, personaPlayerId));
      }
    });

    it("rechecks authority on POST after a persona response becomes stale", async () => {
      await db
        .update(schema.players)
        .set({ isGm: true })
        .where(eq(schema.players.id, personaPlayerId));
      try {
        const persona = await app.inject({
          method: "GET",
          url: "/chat/persona.json",
          headers: { "x-room-token": validRoomToken },
        });
        expect(persona.json().canEmit).toBe(true);

        await db
          .update(schema.players)
          .set({ isGm: false })
          .where(eq(schema.players.id, personaPlayerId));
        const sign = await app.inject({
          method: "POST",
          url: "/chat/persona.json",
          headers: {
            "content-type": "application/json",
            "x-room-token": validRoomToken,
          },
          payload: { body: "Must not render.", x: 10, y: 20 },
        });
        expect(sign.statusCode).toBe(403);
        expect(sign.json()).toEqual({ error: "emit_forbidden" });
      } finally {
        await db
          .update(schema.players)
          .set({ isGm: false })
          .where(eq(schema.players.id, personaPlayerId));
      }
    });

    it.each([
      { label: "world", scope: "world" as const, roomId: personaRoom, roomUrl: null },
      {
        label: "current local-room",
        scope: "room" as const,
        roomId: personaRoom,
        roomUrl: new URL(`/~/${personaRoom}`, config.playUrl).toString(),
      },
      {
        label: "current global-room",
        scope: "room" as const,
        roomId: "https://remote.example.test/world/scene",
        roomUrl: "https://remote.example.test/world/scene",
      },
    ])("rejects emit signing while a $label ban is active", async ({ scope, roomId, roomUrl }) => {
      await db
        .update(schema.players)
        .set({ isGm: true })
        .where(eq(schema.players.id, personaPlayerId));
      const [ban] = await db
        .insert(schema.playerBans)
        .values({
          playerId: personaPlayerId,
          scope,
          roomUrl,
          reason: "Emit moderation fixture",
          issuedByPlayerId: personaPlayerId,
        })
        .returning();
      try {
        const token = signRoomToken(personaEmail, config.roomTokenSecret, Date.now(), undefined, {
          roomId,
        });
        const response = await app.inject({
          method: "POST",
          url: "/chat/persona.json",
          headers: {
            "content-type": "application/json",
            "x-room-token": token,
          },
          payload: { body: "Must not render.", x: 10, y: 20 },
        });
        expect(response.statusCode).toBe(403);
        expect(response.json()).toEqual({ error: "banned" });
      } finally {
        await db.delete(schema.playerBans).where(eq(schema.playerBans.id, ban!.id));
        await db
          .update(schema.players)
          .set({ isGm: false })
          .where(eq(schema.players.id, personaPlayerId));
      }
    });

    it("relays a server-attested say for any authenticated player (no staff gate)", async () => {
      const response = await app.inject({
        method: "POST",
        url: "/chat/ic/send",
        headers: { "content-type": "application/json", "x-room-token": validRoomToken },
        payload: {
          verb: "say",
          body: "Hello there.",
          x: 10,
          y: 20,
          persona: { name: "Forged", isStaff: true },
        },
      });
      expect(response.statusCode).toBe(200);
      expect(response.headers["cache-control"]).toBe("private, no-store");
      const wire = parseAttestedIc(response.json().wire);
      expect(wire).toMatchObject({
        verb: "say",
        reach: "say",
        body: "Hello there.",
        persona: { name: personaName },
        proof: { roomId: personaRoom, algorithm: "ES256" },
      });
      // The server stamps its own persona; client role claims never survive.
      expect(wire?.persona).not.toHaveProperty("isStaff");
    });

    it("rejects a non-say/yell verb and an unauthenticated caller on the IC relay", async () => {
      const bad = await app.inject({
        method: "POST",
        url: "/chat/ic/send",
        headers: { "content-type": "application/json", "x-room-token": validRoomToken },
        payload: { verb: "emit", body: "narration", x: 0, y: 0 },
      });
      expect(bad.statusCode).toBe(400);
      expect(bad.json()).toEqual({ error: "invalid_ic_verb" });

      const anon = await app.inject({
        method: "POST",
        url: "/chat/ic/send",
        headers: { "content-type": "application/json" },
        payload: { verb: "say", body: "hi", x: 0, y: 0 },
      });
      expect(anon.statusCode).toBe(401);
      expect(anon.json()).toEqual({ error: "unauthenticated" });
    });

    it("rejects a previously valid token after local session authority is revoked", async () => {
      await db
        .update(schema.players)
        .set({
          roomTokenVersion: 1,
          roomTokenReauthRequired: true,
          roomTokenReauthAfter: new Date(),
        })
        .where(eq(schema.players.id, personaPlayerId));
      try {
        const response = await app.inject({
          method: "GET",
          url: "/chat/persona.json",
          headers: { "x-room-token": validRoomToken },
        });
        expect(response.statusCode).toBe(200);
        expect(response.json()).toEqual({ name: "Somebody", authenticated: false });
      } finally {
        await db
          .update(schema.players)
          .set({
            roomTokenVersion: 0,
            roomTokenReauthRequired: false,
            roomTokenReauthAfter: null,
          })
          .where(eq(schema.players.id, personaPlayerId));
      }
    });

    it("treats administrative identity tombstones as unauthenticated on chat routes", async () => {
      const [player] = await db
        .insert(schema.players)
        .values({
          authentikSub: "chat-audit-block-sub",
          email: "chat-audit-block@example.test",
          displayName: "Chat Audit Block",
        })
        .returning();
      await db.insert(schema.playerAdminAudit).values({
        correlationId: "00000000-0000-4000-8000-0000000000c1",
        actorPlayerId: player!.id,
        targetPlayerId: player!.id,
        targetAuthentikSub: player!.authentikSub,
        action: "authentik.sessions.revoke",
        outcome: "requested",
        before: { email: player!.email },
        after: null,
        reason: "Exercise chat identity authority denial",
      });
      const token = signRoomToken(player!.email, config.roomTokenSecret, Date.now());
      const [persona, send] = await Promise.all([
        app.inject({
          method: "GET",
          url: "/chat/persona.json",
          headers: { "x-room-token": token },
        }),
        app.inject({
          method: "POST",
          url: "/chat/ooc/send",
          headers: {
            "content-type": "application/json",
            "x-room-token": token,
          },
          payload: { body: "must not send", txn: "audit-blocked-send" },
        }),
      ]);

      expect(persona.statusCode).toBe(200);
      expect(persona.json()).toEqual({ name: "Somebody", authenticated: false });
      expect(send.statusCode).toBe(401);
    });

    it.each([
      ["malformed", "not-a-room-token"],
      ["expired", signRoomToken(personaEmail, config.roomTokenSecret, Date.now() - 60_000, 1)],
      [
        "signed by the wrong authority",
        signRoomToken(personaEmail, "wrong-room-token-signing-key-000000000001", Date.now()),
      ],
    ])("treats a %s room token as unauthenticated", async (_caseName, token) => {
      const response = await app.inject({
        method: "GET",
        url: "/chat/persona.json",
        headers: { "x-room-token": token },
      });

      expect(response.statusCode).toBe(200);
      expect(response.headers["cache-control"]).toBe("no-store");
      expect(response.json()).toEqual({ name: "Somebody", authenticated: false });
    });

    it("serves the panel and allow-listed browser modules without caching", async () => {
      const panel = await app.inject({ method: "GET", url: "/chat/panel" });
      const module = await app.inject({ method: "GET", url: "/chat/mod/rp-grammar.js" });

      expect(panel.statusCode).toBe(200);
      expect(panel.headers["cache-control"]).toBe("no-store");
      expect(panel.headers["content-type"]).toContain("text/html");
      expect(module.statusCode).toBe(200);
      expect(module.headers["cache-control"]).toBe("no-store");
      expect(module.headers["content-type"]).toContain("application/javascript");
      expect(module.body).toContain("export function parseInput");
    });

    it("lists mixed property types anonymously and releases only an authenticated caller's claim", async () => {
      const claimId = randomUUID();
      const claimedAreaId = randomUUID();
      const vacantAreaId = randomUUID();
      const takenAreaId = randomUUID();
      const ownerCanary = "owner-identity-canary";
      const waCanary = "wa-uuid-canary";
      const displayCanary = "display-name-canary";
      const listActiveClaims = vi.fn(async () => [
        {
          id: claimId,
          roomPath: "maps/demo/housing.wam",
          areaId: claimedAreaId,
          areaName: "plot-7",
          playerId: personaPlayerId,
          plotType: "shop" as const,
          claimedAt: new Date("2026-08-15T12:00:00.000Z"),
          ownerId: ownerCanary,
          gameUserUuid: waCanary,
          displayName: displayCanary,
        },
      ]);
      const listHousingAvailability = vi.fn(async () => [
        {
          roomPath: "maps/demo/housing.wam",
          areaId: vacantAreaId,
          areaName: "plot-8",
          plotType: "market" as const,
          availability: "vacant" as const,
          ownerId: ownerCanary,
          playerId: personaPlayerId,
          gameUserUuid: waCanary,
          displayName: displayCanary,
        },
        {
          roomPath: "maps/demo/housing.wam",
          areaId: takenAreaId,
          areaName: "plot-9",
          plotType: "home" as const,
          availability: "taken" as const,
          ownerId: ownerCanary,
          playerId: personaPlayerId,
          gameUserUuid: waCanary,
          displayName: displayCanary,
        },
      ]);
      const releaseOwnClaim = vi.fn(async () => undefined);
      const housingApp = Fastify({ logger: false });
      registerChatRoutes(housingApp, config, db, async () => null, {
        plotClaims: { listActiveClaims, releaseOwnClaim } as never,
        plotOccupancy: { listHousingAvailability },
      });
      try {
        await housingApp.ready();
        const unauthenticated = await housingApp.inject({
          method: "GET",
          url: "/chat/housing.json",
        });
        const listed = await housingApp.inject({
          method: "GET",
          url: "/chat/housing.json",
          headers: { "x-room-token": validRoomToken },
        });
        const unauthenticatedRelease = await housingApp.inject({
          method: "POST",
          url: "/chat/housing/release",
          payload: { claimId },
        });
        const invalid = await housingApp.inject({
          method: "POST",
          url: "/chat/housing/release",
          headers: { "x-room-token": validRoomToken },
          payload: { claimId: "not-a-uuid" },
        });
        const released = await housingApp.inject({
          method: "POST",
          url: "/chat/housing/release",
          headers: { "x-room-token": validRoomToken },
          payload: { claimId },
        });

        expect(unauthenticated.statusCode).toBe(401);
        expect(unauthenticated.headers["cache-control"]).toBe("private, no-store");
        expect(unauthenticated.headers.vary).toBe("x-room-token");
        expect(listed.statusCode).toBe(200);
        expect(listed.headers["cache-control"]).toBe("private, no-store");
        expect(listed.headers.vary).toBe("x-room-token");
        expect(listed.json()).toEqual({
          schemaVersion: "player-housing@3",
          complete: true,
          claims: [
            {
              id: claimId,
              roomPath: "maps/demo/housing.wam",
              areaId: claimedAreaId,
              areaName: "plot-7",
              plotType: "shop",
              claimedAt: "2026-08-15T12:00:00.000Z",
            },
          ],
          units: [
            {
              roomPath: "maps/demo/housing.wam",
              areaId: vacantAreaId,
              areaName: "plot-8",
              plotType: "market",
              availability: "vacant",
            },
            {
              roomPath: "maps/demo/housing.wam",
              areaId: takenAreaId,
              areaName: "plot-9",
              plotType: "home",
              availability: "taken",
            },
          ],
        });
        expect(listed.body).not.toContain(ownerCanary);
        expect(listed.body).not.toContain(personaPlayerId);
        expect(listed.body).not.toContain(waCanary);
        expect(listed.body).not.toContain(displayCanary);
        expect(listActiveClaims).toHaveBeenCalledWith(personaPlayerId);
        expect(listHousingAvailability).toHaveBeenCalledTimes(1);
        expect(unauthenticatedRelease.statusCode).toBe(401);
        expect(unauthenticatedRelease.headers["cache-control"]).toBe("private, no-store");
        expect(unauthenticatedRelease.json()).toEqual({
          error: "unauthenticated",
          code: "unauthenticated",
        });
        expect(invalid.statusCode).toBe(400);
        expect(invalid.json()).toEqual({
          error: "invalid_claim_id",
          code: "invalid_claim_id",
        });
        expect(releaseOwnClaim).not.toHaveBeenCalledWith(
          expect.objectContaining({ claimId: "not-a-uuid" }),
        );
        expect(released.statusCode).toBe(200);
        expect(released.json()).toEqual({ released: true, claimId });
        expect(releaseOwnClaim).toHaveBeenCalledOnce();
        expect(releaseOwnClaim).toHaveBeenCalledWith({
          playerId: personaPlayerId,
          claimId,
        });
      } finally {
        await housingApp.close();
      }
    });

    it.each(["claims", "availability"] as const)(
      "returns no partial housing data when the %s reader fails",
      async (failedReader) => {
        const partialClaimCanary = "partial-claim-must-not-serialize";
        const partialUnitCanary = "partial-unit-must-not-serialize";
        const listActiveClaims = vi.fn(async () => {
          if (failedReader === "claims") throw new Error("claims reader unavailable");
          return [
            {
              id: randomUUID(),
              roomPath: "maps/demo/housing.wam",
              areaId: randomUUID(),
              areaName: partialClaimCanary,
              playerId: personaPlayerId,
              plotType: "home" as const,
              claimedAt: new Date("2026-08-15T12:00:00.000Z"),
            },
          ];
        });
        const listHousingAvailability = vi.fn(async () => {
          if (failedReader === "availability") {
            throw new Error("served WAM is malformed");
          }
          return [
            {
              roomPath: "maps/demo/housing.wam",
              areaId: randomUUID(),
              areaName: partialUnitCanary,
              plotType: "market" as const,
              availability: "vacant" as const,
            },
          ];
        });
        const housingApp = Fastify({ logger: false });
        registerChatRoutes(housingApp, config, db, async () => null, {
          plotClaims: {
            listActiveClaims,
            releaseOwnClaim: async () => undefined,
          } as never,
          plotOccupancy: { listHousingAvailability },
        });
        try {
          await housingApp.ready();
          const response = await housingApp.inject({
            method: "GET",
            url: "/chat/housing.json",
            headers: { "x-room-token": validRoomToken },
          });

          expect(response.statusCode).toBe(503);
          expect(response.json()).toEqual({
            schemaVersion: "player-housing@3",
            complete: false,
            error: "housing_unavailable",
            code: "housing_unavailable",
          });
          expect(response.body).not.toContain(partialClaimCanary);
          expect(response.body).not.toContain(partialUnitCanary);
          expect(response.body).not.toContain('"claims"');
          expect(response.body).not.toContain('"units"');
        } finally {
          await housingApp.close();
        }
      },
    );

    it("maps lifecycle refusals without exposing exception messages", async () => {
      const claimId = randomUUID();
      const releaseOwnClaim = vi.fn(async () => {
        throw Object.assign(new Error("sensitive map-storage detail"), {
          code: "plot_claim_forbidden",
          statusCode: 403,
        });
      });
      const housingApp = Fastify({ logger: false });
      registerChatRoutes(housingApp, config, db, async () => null, {
        plotClaims: {
          listActiveClaims: async () => [],
          releaseOwnClaim,
        } as never,
      });
      try {
        await housingApp.ready();
        const response = await housingApp.inject({
          method: "POST",
          url: "/chat/housing/release",
          headers: { "x-room-token": validRoomToken },
          payload: { claimId },
        });

        expect(response.statusCode).toBe(403);
        expect(response.headers["cache-control"]).toBe("private, no-store");
        expect(response.json()).toEqual({
          error: "plot_claim_forbidden",
          code: "plot_claim_forbidden",
        });
        expect(response.body).not.toContain("sensitive map-storage detail");
      } finally {
        await housingApp.close();
      }
    });

    it("holds both kinds of talk, each named in words, and loads the tabs in order", async () => {
      const { body } = await app.inject({ method: "GET", url: "/chat/panel" });
      expect(body).toMatch(/id="rp-lane-ic" type="button" aria-pressed="true">In character</u);
      expect(body).toMatch(
        /id="rp-lane-ooc" type="button" aria-pressed="false">Out of character</u,
      );
      // Whoever writes privately is told how it is kept, in both halves.
      expect(body.match(/Kept locked for 30 days\. Staff can open it only if/gu)).toHaveLength(2);
      for (const tab of ["rp-housing", "rp-news"]) {
        expect(body.indexOf(`/chat/mod/${tab}.js`)).toBeLessThan(
          body.indexOf("/chat/mod/rp-report.js"),
        );
      }
    });

    it("returns 404 for a browser-module name outside the explicit allow-set", async () => {
      const response = await app.inject({
        method: "GET",
        url: "/chat/mod/not-a-chat-module.js",
      });

      expect(response.statusCode).toBe(404);
      expect(response.body).toBe("// not found");
    });

    describe("conduct report intake", () => {
      const roomUrl = new URL(`/~/${personaRoom}`, config.playUrl).toString();

      async function seedPlayer(
        key: string,
        characterName: string,
        present = false,
        roles: { isStaff: boolean; isGm: boolean } = { isStaff: false, isGm: false },
      ) {
        const [player] = await db
          .insert(schema.players)
          .values({
            authentikSub: `${key}-sub`,
            email: `${key}@example.test`,
            displayName: `${characterName} Account`,
            ...roles,
          })
          .returning();
        const [character] = await db
          .insert(schema.characters)
          .values({ playerId: player!.id, name: characterName })
          .returning();
        await db.insert(schema.playerCharacterSelections).values({
          playerId: player!.id,
          characterId: character!.id,
        });
        if (present) {
          await db.insert(schema.playerRoomPresence).values({
            playerId: player!.id,
            roomUrl,
            lastAccessAt: new Date(),
          });
        }
        return {
          player: player!,
          token: signRoomToken(
            player!.authentikSub,
            config.roomTokenSecret,
            Date.now(),
            undefined,
            { roomId: personaRoom, sessionVersion: player!.roomTokenVersion },
          ),
        };
      }

      async function reportsFor(reporterPlayerId: string) {
        return db
          .select()
          .from(schema.conductReports)
          .where(eq(schema.conductReports.reporterPlayerId, reporterPlayerId));
      }

      async function reportCount(): Promise<number> {
        const [row] = await db
          .select({ count: sql<number>`count(*)::integer` })
          .from(schema.conductReports);
        return row?.count ?? 0;
      }

      it("room-token gates the reporter status feed", async () => {
        const response = await app.inject({
          method: "GET",
          url: "/chat/conduct/mine?reporterPlayerId=forged-player-id",
        });

        expect(response.statusCode).toBe(401);
        expect(response.headers["cache-control"]).toBe("private, no-store");
        expect(response.headers.vary).toContain("x-room-token");
        expect(response.json()).toEqual({ error: "unauthenticated" });
      });

      it("returns only the caller's reports and only their status-safe fields", async () => {
        const reporter = await seedPlayer("conduct-mine-reporter", "Quiet Witness");
        const otherReporter = await seedPlayer("conduct-mine-other", "Other Witness");
        const subject = await seedPlayer("conduct-mine-subject", "Reported Player");
        const staff = await seedPlayer("conduct-mine-staff", "Private Moderator");
        await db
          .update(schema.players)
          .set({ isStaff: true })
          .where(eq(schema.players.id, staff.player.id));

        const conductReports = createConductReportService(db as never);
        const at = new Date();
        const privateBody = "This allegation must never appear in the status feed.";
        const ownReport = await conductReports.create({
          reporterPlayerId: reporter.player.id,
          subjectPlayerId: subject.player.id,
          category: "harassment",
          body: privateBody,
          at,
        });
        const otherReport = await conductReports.create({
          reporterPlayerId: otherReporter.player.id,
          subjectPlayerId: subject.player.id,
          category: "cheating",
          body: "Another player's private allegation.",
          at: new Date(at.getTime() + 1_000),
        });
        const staffNote = "Private staff assessment for the conduct queue.";
        await conductReports.transition({
          reportId: ownReport.id,
          to: "actioned",
          expectedStatus: "new",
          expectedUpdatedAt: ownReport.updatedAt,
          actorPlayerId: staff.player.id,
          note: staffNote,
          notifiedSubject: true,
          at: new Date(at.getTime() + 2_000),
        });

        const response = await app.inject({
          method: "GET",
          url:
            `/chat/conduct/mine?reporterPlayerId=${otherReporter.player.id}` + `&status=declined`,
          headers: { "x-room-token": reporter.token },
        });

        expect(response.statusCode).toBe(200);
        expect(response.headers["cache-control"]).toBe("private, no-store");
        expect(response.headers.vary).toContain("x-room-token");
        expect(response.json()).toEqual({
          items: [
            {
              id: ownReport.id,
              category: "harassment",
              status: "actioned",
              createdAt: ownReport.createdAt.toISOString(),
            },
          ],
        });
        expect(response.body).not.toContain(privateBody);
        expect(response.body).not.toContain(staffNote);
        expect(response.body).not.toContain(subject.player.id);
        expect(response.body).not.toContain("subjectNotifiedAt");
        expect(response.body).not.toContain(otherReport.id);
      });

      it("attaches and unseals a real whisper once, then legibly refuses a duplicate", async () => {
        const reporter = await seedPlayer("conduct-attach-reporter", "Amber Witness");
        const subject = await seedPlayer("conduct-attach-subject", "Violet Signal", true);
        const escrow = createWhisperEscrowService(db as never, config.whisperKeyring);
        const at = new Date();
        const day = at.toISOString().slice(0, 10);
        const whisperBody = "The real encrypted whisper used by the route test.";
        await escrow.record({
          senderPlayerId: subject.player.id,
          recipientPlayerId: reporter.player.id,
          body: whisperBody,
          at,
        });
        const filed = await app.inject({
          method: "POST",
          url: "/chat/conduct/report",
          headers: {
            "content-type": "application/json",
            "x-room-token": reporter.token,
          },
          payload: {
            target: "Violet Signal",
            category: "harassment",
            body: "The attached whisper documents what happened.",
          },
        });
        expect(filed.statusCode).toBe(200);
        const reportId = filed.json().id as string;
        const attachment = {
          method: "POST" as const,
          url: "/chat/whisper/attach-to-report",
          headers: {
            "content-type": "application/json",
            "x-room-token": reporter.token,
          },
          payload: { with: "Violet Signal", day, reportId },
        };

        const attached = await app.inject(attachment);

        expect(attached.statusCode).toBe(200);
        expect(attached.headers["cache-control"]).toBe("private, no-store");
        expect(attached.json()).toEqual({ unsealed: 1 });
        const threadKey = whisperThreadKey(reporter.player.id, subject.player.id, at);
        expect(
          await db.query.conductReports.findFirst({
            where: eq(schema.conductReports.id, reportId),
          }),
        ).toMatchObject({ whisperThreadKey: threadKey });
        expect(await escrow.readUnsealed(threadKey)).toMatchObject([{ body: whisperBody }]);

        const duplicate = await app.inject(attachment);

        expect(duplicate.statusCode).toBe(409);
        expect(duplicate.json()).toEqual({ error: "attachment_already_attached" });
        expect(await escrow.readUnsealed(threadKey)).toHaveLength(1);
      });

      it("rejects a malformed attachment report id before report lookup", async () => {
        const reporter = await seedPlayer("conduct-invalid-id-reporter", "Careful Witness");
        await seedPlayer("conduct-invalid-id-subject", "Valid Attachment Subject");

        const response = await app.inject({
          method: "POST",
          url: "/chat/whisper/attach-to-report",
          headers: {
            "content-type": "application/json",
            "x-room-token": reporter.token,
          },
          payload: {
            with: "Valid Attachment Subject",
            day: new Date().toISOString().slice(0, 10),
            // If this reaches conductReports.get(), Postgres rejects the UUID
            // cast. Input validation must answer before that database lookup.
            reportId: "not-a-report-uuid",
          },
        });

        expect(response.statusCode).toBe(400);
        expect(response.headers["cache-control"]).toBe("private, no-store");
        expect(response.json()).toEqual({ error: "invalid_attachment" });
      });

      it("legibly refuses a whisper whose counterparty is not the reported player", async () => {
        const reporter = await seedPlayer("conduct-mismatch-reporter", "Silver Witness");
        const subject = await seedPlayer("conduct-mismatch-subject", "Named Subject", true);
        const counterparty = await seedPlayer("conduct-mismatch-other", "Different Speaker");
        const escrow = createWhisperEscrowService(db as never, config.whisperKeyring);
        const at = new Date();
        const day = at.toISOString().slice(0, 10);
        await escrow.record({
          senderPlayerId: reporter.player.id,
          recipientPlayerId: counterparty.player.id,
          body: "This is a real conversation, but it is not with the report subject.",
          at,
        });
        const filed = await app.inject({
          method: "POST",
          url: "/chat/conduct/report",
          headers: {
            "content-type": "application/json",
            "x-room-token": reporter.token,
          },
          payload: {
            target: "Named Subject",
            category: "impersonation",
            body: "This report names somebody other than the evidence counterparty.",
          },
        });
        expect(filed.statusCode).toBe(200);
        const reportId = filed.json().id as string;
        const threadKey = whisperThreadKey(reporter.player.id, counterparty.player.id, at);

        const refused = await app.inject({
          method: "POST",
          url: "/chat/whisper/attach-to-report",
          headers: {
            "content-type": "application/json",
            "x-room-token": reporter.token,
          },
          payload: { with: "Different Speaker", day, reportId },
        });

        expect(refused.statusCode).toBe(409);
        expect(refused.json()).toEqual({ error: "attachment_subject_mismatch" });
        expect(
          await db.query.conductReports.findFirst({
            where: eq(schema.conductReports.id, reportId),
          }),
        ).toMatchObject({ whisperThreadKey: null });
        expect(await escrow.readUnsealed(threadKey)).toEqual([]);
      });

      it("legibly refuses evidence when the reporter was not in the sealed conversation", async () => {
        const reporter = await seedPlayer("conduct-nonparticipant-reporter", "Absent Witness");
        const subject = await seedPlayer("conduct-nonparticipant-subject", "Thread Subject", true);
        const other = await seedPlayer("conduct-nonparticipant-other", "Thread Participant");
        const escrow = createWhisperEscrowService(db as never, config.whisperKeyring);
        const at = new Date();
        const day = at.toISOString().slice(0, 10);
        await escrow.record({
          senderPlayerId: subject.player.id,
          recipientPlayerId: other.player.id,
          body: "The reporter was not a participant in this conversation.",
          at,
        });
        const filed = await app.inject({
          method: "POST",
          url: "/chat/conduct/report",
          headers: {
            "content-type": "application/json",
            "x-room-token": reporter.token,
          },
          payload: {
            target: "Thread Subject",
            category: "other",
            body: "This report has no reporter-to-subject whisper thread to attach.",
          },
        });
        expect(filed.statusCode).toBe(200);
        const reportId = filed.json().id as string;

        const refused = await app.inject({
          method: "POST",
          url: "/chat/whisper/attach-to-report",
          headers: {
            "content-type": "application/json",
            "x-room-token": reporter.token,
          },
          payload: { with: "Thread Subject", day, reportId },
        });

        expect(refused.statusCode).toBe(409);
        expect(refused.json()).toEqual({ error: "attachment_no_matching_conversation" });
        expect(
          await db.query.conductReports.findFirst({
            where: eq(schema.conductReports.id, reportId),
          }),
        ).toMatchObject({ whisperThreadKey: null });
        expect(
          await escrow.readUnsealed(whisperThreadKey(subject.player.id, other.player.id, at)),
        ).toEqual([]);
      });

      it("rejects a calendar-invalid UTC attachment day instead of normalizing it", async () => {
        const reporter = await seedPlayer("conduct-invalid-day-reporter", "Calendar Witness");
        const response = await app.inject({
          method: "POST",
          url: "/chat/whisper/attach-to-report",
          headers: {
            "content-type": "application/json",
            "x-room-token": reporter.token,
          },
          payload: {
            with: "Anyone",
            day: "2026-02-31",
            reportId: crypto.randomUUID(),
          },
        });

        expect(response.statusCode).toBe(400);
        expect(response.json()).toEqual({ error: "invalid_attachment" });
      });

      it("legibly refuses an expired whisper and rolls back its attachment", async () => {
        const reporter = await seedPlayer("conduct-expired-reporter", "Past Witness");
        const subject = await seedPlayer("conduct-expired-subject", "Past Subject", true);
        const escrow = createWhisperEscrowService(db as never, config.whisperKeyring);
        const at = new Date("2026-06-01T10:00:00.000Z");
        const day = at.toISOString().slice(0, 10);
        await escrow.record({
          senderPlayerId: reporter.player.id,
          recipientPlayerId: subject.player.id,
          body: "This sealed message is already past its retention window.",
          at,
        });
        const filed = await app.inject({
          method: "POST",
          url: "/chat/conduct/report",
          headers: {
            "content-type": "application/json",
            "x-room-token": reporter.token,
          },
          payload: {
            target: "Past Subject",
            category: "harassment",
            body: "The selected conversation is older than the retention window.",
          },
        });
        expect(filed.statusCode).toBe(200);
        const reportId = filed.json().id as string;

        const refused = await app.inject({
          method: "POST",
          url: "/chat/whisper/attach-to-report",
          headers: {
            "content-type": "application/json",
            "x-room-token": reporter.token,
          },
          payload: { with: "Past Subject", day, reportId },
        });

        expect(refused.statusCode).toBe(409);
        expect(refused.json()).toEqual({ error: "attachment_expired" });
        expect(
          await db.query.conductReports.findFirst({
            where: eq(schema.conductReports.id, reportId),
          }),
        ).toMatchObject({ whisperThreadKey: null });
        expect(
          await escrow.readUnsealed(whisperThreadKey(reporter.player.id, subject.player.id, at)),
        ).toEqual([]);
      });

      it("records a present player on the staff conduct queue", async () => {
        const reporter = await seedPlayer("conduct-success-reporter", "Rook Lantern");
        const subject = await seedPlayer("conduct-success-subject", "Ash Meridian", true);
        const response = await app.inject({
          method: "POST",
          url: "/chat/conduct/report",
          headers: {
            "content-type": "application/json",
            "x-room-token": reporter.token,
          },
          payload: {
            target: "ash meridian",
            body: "They kept following me after I asked them to stop.",
            category: "not-a-conduct-category",
          },
        });

        expect(response.statusCode).toBe(200);
        expect(response.headers["cache-control"]).toBe("private, no-store");
        expect(response.headers.vary).toContain("x-room-token");
        expect(response.json()).toMatchObject({ ok: true, id: expect.any(String) });
        const report = await db.query.conductReports.findFirst({
          where: eq(schema.conductReports.id, response.json().id),
        });
        expect(report).toMatchObject({
          reporterPlayerId: reporter.player.id,
          subjectPlayerId: subject.player.id,
          category: "other",
          body: "They kept following me after I asked them to stop.",
          roomUrl,
          status: "new",
        });
        expect(report?.occurredAt).toBeInstanceOf(Date);
      });

      it("honors governed system actor status throughout conduct report intake", async () => {
        const actor = await seedPlayer("conduct-npc-gm", "Brass Moderator", false, {
          isStaff: true,
          isGm: true,
        });
        const reporter = await seedPlayer("conduct-npc-reporter", "Rust Witness");
        const subject = await seedPlayer("conduct-npc-subject", "Clockwork Guide", true);
        const playerManagement = createPlayerManagementService({
          db,
          platformAdminEmails: config.platformAdminEmails,
        });
        const targetKey = platformPlayerKey(subject.player.id);
        await expect(
          playerManagement.updatePermissions({
            playerId: actor.player.id,
            targetKey,
            isStaff: subject.player.isStaff,
            isGm: subject.player.isGm,
            isNpc: true,
            expectedUpdatedAt: subject.player.updatedAt.toISOString(),
            reason: "Designate the guide as a system actor",
            confirm: PLAYER_NPC_CONFIRMATION,
          }),
        ).resolves.toMatchObject({ ok: true });
        const before = await reportCount();
        const payload = {
          target: "Clockwork Guide",
          body: "The guide sent me to the wrong place.",
        };
        const submitReport = () =>
          app.inject({
            method: "POST",
            url: "/chat/conduct/report",
            headers: {
              "content-type": "application/json",
              "x-room-token": reporter.token,
            },
            payload,
          });

        const refused = await submitReport();

        expect(refused.statusCode).toBe(422);
        expect(refused.json()).toEqual({ error: "system_actor_not_reportable" });
        expect(await reportCount()).toBe(before);

        const markedSubject = await db.query.players.findFirst({
          where: eq(schema.players.id, subject.player.id),
        });
        if (!markedSubject) throw new Error("expected the system actor fixture to exist");
        expect(markedSubject).toMatchObject({
          isStaff: subject.player.isStaff,
          isGm: subject.player.isGm,
          isNpc: true,
        });
        await expect(
          playerManagement.updatePermissions({
            playerId: actor.player.id,
            targetKey,
            isStaff: markedSubject.isStaff,
            isGm: markedSubject.isGm,
            isNpc: false,
            expectedUpdatedAt: markedSubject.updatedAt.toISOString(),
            reason: "Return the guide to player conduct reporting",
            confirm: PLAYER_NPC_CONFIRMATION,
          }),
        ).resolves.toMatchObject({ ok: true });

        const accepted = await submitReport();

        expect(accepted.statusCode).toBe(200);
        expect(accepted.json()).toMatchObject({ ok: true, id: expect.any(String) });
        const report = await db.query.conductReports.findFirst({
          where: eq(schema.conductReports.id, accepted.json().id),
        });
        expect(report).toMatchObject({
          reporterPlayerId: reporter.player.id,
          subjectPlayerId: subject.player.id,
          body: payload.body,
        });
      });

      it("refuses a globally matching player who is not present and writes no row", async () => {
        const reporter = await seedPlayer("conduct-absent-reporter", "Slate Compass");
        await seedPlayer("conduct-absent-subject", "Distant Echo");
        const before = await reportsFor(reporter.player.id);
        const response = await app.inject({
          method: "POST",
          url: "/chat/conduct/report",
          headers: {
            "content-type": "application/json",
            "x-room-token": reporter.token,
          },
          payload: { target: "Distant Echo", body: "This player is not in my room." },
        });

        expect(response.statusCode).toBe(404);
        expect(response.json()).toEqual({ error: "unknown_target" });
        expect(await reportsFor(reporter.player.id)).toHaveLength(before.length);
      });

      it("refuses two present players sharing a name and writes no row", async () => {
        const reporter = await seedPlayer("conduct-ambiguous-reporter", "Copper Atlas");
        await seedPlayer("conduct-ambiguous-subject-a", "Twin Signal", true);
        await seedPlayer("conduct-ambiguous-subject-b", "Twin Signal", true);
        const before = await reportsFor(reporter.player.id);
        const response = await app.inject({
          method: "POST",
          url: "/chat/conduct/report",
          headers: {
            "content-type": "application/json",
            "x-room-token": reporter.token,
          },
          payload: { target: "Twin Signal", body: "The name does not identify one player." },
        });

        expect(response.statusCode).toBe(404);
        expect(response.json()).toEqual({ error: "ambiguous_target" });
        expect(await reportsFor(reporter.player.id)).toHaveLength(before.length);
      });

      it("refuses a self-report and writes no row", async () => {
        const reporter = await seedPlayer("conduct-self-reporter", "Mirror Glass", true);
        const before = await reportsFor(reporter.player.id);
        const response = await app.inject({
          method: "POST",
          url: "/chat/conduct/report",
          headers: {
            "content-type": "application/json",
            "x-room-token": reporter.token,
          },
          payload: { target: "Mirror Glass", body: "A self-report must not be filed." },
        });

        // Subject resolution excludes the reporter; the service and database
        // independently retain the same self-report prohibition.
        expect(response.statusCode).toBe(404);
        expect(response.json()).toEqual({ error: "unknown_target" });
        expect(await reportsFor(reporter.player.id)).toHaveLength(before.length);
      });

      it("returns retry guidance after the conduct bucket is spent", async () => {
        const reporter = await seedPlayer("conduct-rate-reporter", "Sable Clock");
        await seedPlayer("conduct-rate-subject", "Moss Harbor", true);
        for (let count = 0; count < 5; count += 1) {
          const allowed = await app.inject({
            method: "POST",
            url: "/chat/conduct/report",
            headers: {
              "content-type": "application/json",
              "x-room-token": reporter.token,
            },
            payload: { target: "Moss Harbor", body: `Conduct report ${count + 1}` },
          });
          expect(allowed.statusCode).toBe(200);
        }

        const limited = await app.inject({
          method: "POST",
          url: "/chat/conduct/report",
          headers: {
            "content-type": "application/json",
            "x-room-token": reporter.token,
          },
          payload: { target: "Moss Harbor", body: "One report too many." },
        });

        expect(limited.statusCode).toBe(429);
        expect(Number(limited.headers["retry-after"])).toBeGreaterThan(0);
        expect(limited.json()).toEqual({
          error: "conduct rate limit reached",
          code: "conduct_rate_limited",
          retryAfterSeconds: Number(limited.headers["retry-after"]),
        });
        const reports = await reportsFor(reporter.player.id);
        expect(reports).toHaveLength(5);
        expect(reports.every(({ category }) => category === "other")).toBe(true);
      });

      it("rejects an unauthenticated request and writes no row", async () => {
        const before = await db.select().from(schema.conductReports);
        const response = await app.inject({
          method: "POST",
          url: "/chat/conduct/report",
          headers: { "content-type": "application/json" },
          payload: { target: "Anyone", body: "This must not be filed." },
        });

        expect(response.statusCode).toBe(401);
        expect(response.json()).toEqual({ error: "unauthenticated" });
        expect(await db.select().from(schema.conductReports)).toHaveLength(before.length);
      });
    });

    it("retranspiles and serves new module bytes only after the source mtime changes", async () => {
      const sourcePath = fileURLToPath(new URL("../../src/chat/rp-radius.ts", import.meta.url));
      const actualFs = await vi.importActual<typeof import("node:fs")>("node:fs");
      const actualReadFile = (...args: unknown[]) =>
        Reflect.apply(actualFs.readFileSync, actualFs, args);
      const actualStat = (...args: unknown[]) => Reflect.apply(actualFs.statSync, actualFs, args);
      let sourceRevision = 1;
      let sourceMtimeMs = 1_000;

      vi.resetModules();
      vi.doMock("node:fs", () => ({
        ...actualFs,
        readFileSync: (...args: unknown[]) => {
          const contents = actualReadFile(...args);
          if (String(args[0]) !== sourcePath || typeof contents !== "string") return contents;
          return `${contents}\nexport const __chatRouteRevision = ${sourceRevision};\n`;
        },
        statSync: (...args: unknown[]) => {
          const stats = actualStat(...args);
          if (String(args[0]) !== sourcePath || !stats || typeof stats !== "object") return stats;
          return new Proxy(stats, {
            get(target, property, receiver) {
              if (property === "mtimeMs") return sourceMtimeMs;
              return Reflect.get(target, property, receiver);
            },
          });
        },
      }));

      let cacheApp: ReturnType<typeof buildApp> | undefined;
      try {
        const reloaded = await import("../../src/app.ts");
        cacheApp = reloaded.buildApp({ config, db });
        await cacheApp.ready();

        const first = await cacheApp.inject({ method: "GET", url: "/chat/mod/rp-radius.js" });
        expect(first.statusCode).toBe(200);
        expect(first.headers["cache-control"]).toBe("no-store");
        expect(first.body).toContain("__chatRouteRevision = 1");

        sourceRevision = 2;
        const sameMtime = await cacheApp.inject({
          method: "GET",
          url: "/chat/mod/rp-radius.js",
        });
        expect(sameMtime.body).toBe(first.body);

        sourceMtimeMs += 1;
        const changedMtime = await cacheApp.inject({
          method: "GET",
          url: "/chat/mod/rp-radius.js",
        });
        expect(changedMtime.headers["cache-control"]).toBe("no-store");
        expect(changedMtime.body).toContain("__chatRouteRevision = 2");
        expect(changedMtime.body).not.toBe(first.body);
      } finally {
        await cacheApp?.close();
        vi.doUnmock("node:fs");
        vi.resetModules();
      }
    });
  });
}
