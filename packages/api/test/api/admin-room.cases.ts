import { describe, expect, it } from "vitest";
import { and, eq, ne, schema } from "@manytowns/db";
import {
  avatarEffectiveCacheComponent,
  avatarPolicyCacheComponent,
} from "../../src/asset-registry/index.ts";
import { loadAvatarRegistryRecords } from "../../src/asset-registry/repository.ts";
import { getCatalog } from "../../src/lpc-catalog.ts";
import { verifyRoomToken } from "../../src/room-token.ts";
import { characterWokaTexture } from "../../src/woka.ts";
import { createReadyCharacter } from "../support/api-fixtures.ts";
import { LIGHT_KEEPER_TAG } from "../../../wa-maps/src/light/room-light.ts";
import { FIGURE_DIRECTOR_TAG } from "../../../../rpgjs/src/shared/placed-figures.ts";
import { app, config, db, PLAY, TOKEN } from "../support/api-harness.ts";

export function registerAdminRoomCases() {
  const avatarVersionFor = async (appearanceVersion: Date, authority: "public" | "staff" | "gm") =>
    avatarEffectiveCacheComponent(
      appearanceVersion,
      avatarPolicyCacheComponent(getCatalog(), await loadAvatarRegistryRecords(db)),
      authority,
    );
  const publicAvatarVersion = (appearanceVersion: Date) =>
    avatarVersionFor(appearanceVersion, "public");

  describe("/api/room discovery", () => {
    const sameWorld = (params: Record<string, string | string[]>) => {
      const query = new URLSearchParams();
      for (const [key, value] of Object.entries(params)) {
        for (const v of Array.isArray(value) ? value : [value]) query.append(key, v);
      }
      return app.inject({
        method: "GET",
        url: `/api/room/sameWorld?${query}`,
        headers: { authorization: TOKEN },
      });
    };

    it("should expose local permission tags for game area editors", async () => {
      const response = await app.inject({
        method: "GET",
        url: "/api/room/tags?roomUrl=/~/maps/demo/mainstreet.wam",
        headers: { authorization: TOKEN },
      });
      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual(["admin", "editor"]);
    });

    it("should list public rooms in the current hub plus public hub entrances", async () => {
      const response = await sameWorld({
        roomUrl: `${PLAY}/~/maps/demo/mainstreet.wam`,
      });
      expect(response.statusCode).toBe(200);
      const body = response.json() as { name: string; roomUrl: string; wamUrl: string }[];
      const roomUrls = body.map((room) => room.roomUrl);

      expect(roomUrls).toContain("/~/maps/demo/mainstreet.wam");
      expect(roomUrls).toContain("/~/maps/interiors/shelter.wam");
      expect(roomUrls).toContain("/~/maps/demo/crossroads.wam");
      expect(roomUrls).not.toContain("/~/maps/interiors/old-gatehouse.wam");
      expect(roomUrls).toContain("/~/maps/lobby/module-lobby.wam");
      expect(roomUrls).toContain("/~/maps/demo/spatial-audio.wam");
      expect(roomUrls).not.toContain("/~/maps/zoo/lobby.wam");
      expect(body.find((room) => room.roomUrl === "/~/maps/demo/mainstreet.wam")).toMatchObject({
        name: "Oldtown / Main Street",
        wamUrl: `${config.publicMapStorageUrl}/maps/demo/mainstreet.wam`,
      });
    });

    it("should include staff-only rooms for admin/editor tags", async () => {
      const response = await sameWorld({
        roomUrl: `${PLAY}/~/maps/demo/mainstreet.wam`,
        tags: "editor",
      });
      const body = response.json() as { name: string; roomUrl: string }[];
      const roomUrls = body.map((room) => room.roomUrl);

      expect(roomUrls).toContain("/~/maps/zoo/lobby.wam");
      expect(roomUrls).toContain("/~/maps/test/generator-test.wam");
      expect(roomUrls).toContain("/~/maps/interiors/old-gatehouse.wam");
      expect(body.find((room) => room.roomUrl === "/~/maps/zoo/lobby.wam")?.name).toBe(
        "Builder Gallery / The Zoo",
      );
    });
  });

  describe("/api/room/access", () => {
    const access = (params: Record<string, string | string[]>) => {
      const query = new URLSearchParams();
      for (const [key, value] of Object.entries(params)) {
        for (const v of Array.isArray(value) ? value : [value]) query.append(key, v);
      }
      return app.inject({
        method: "GET",
        url: `/api/room/access?${query}`,
        headers: { authorization: TOKEN },
      });
    };
    const room = `${PLAY}/_/global/example.com/map.tmj`;

    it("should JIT-provision a player by email identifier and require character setup", async () => {
      const response = await access({
        userIdentifier: "newplayer@example.com",
        playUri: room,
        characterTextureIds: "male1",
      });
      const body = response.json();
      expect(response.statusCode).toBe(200);
      expect(response.headers["cache-control"]).toBe("private, no-store");
      expect(body).toMatchObject({
        status: "error",
        type: "redirect",
        urlToRedirect: "http://app.manytowns.localhost/characters",
      });

      const player = await db.query.players.findFirst({
        where: eq(schema.players.email, "newplayer@example.com"),
      });
      expect(player).toBeDefined();
    });

    it("should not create a duplicate player on the second visit", async () => {
      await access({ userIdentifier: "repeat@example.com", playUri: room });
      await access({ userIdentifier: "repeat@example.com", playUri: room });
      const rows = await db
        .select()
        .from(schema.players)
        .where(eq(schema.players.email, "repeat@example.com"));
      expect(rows).toHaveLength(1);
    });

    it("should not accept game picker textures as a bypass when no character is selected", async () => {
      const response = await access({
        userIdentifier: "survivor@example.com",
        playUri: room,
        characterTextureIds: "lpc-survivor-male-light-scav",
      });
      const body = response.json();
      expect(body).toMatchObject({
        status: "error",
        type: "redirect",
        urlToRedirect: "http://app.manytowns.localhost/characters",
      });
    });

    it("should use the selected character and keep game ownership identity separate from OIDC", async () => {
      const gameUserUuid = "mt:38886";
      const [player] = await db
        .insert(schema.players)
        .values({
          authentikSub: "canonical-oidc-sub-selected",
          gameUserUuid,
          email: "selected@example.com",
          displayName: "Account Name",
        })
        .returning();
      const [character] = await db
        .insert(schema.characters)
        .values({ playerId: player!.id, name: "Selected Cook" })
        .returning();
      const [appearance] = await db
        .insert(schema.characterAppearance)
        .values({
          characterId: character!.id,
          bodyBase: "human",
          bodyType: "male",
          skinTint: "light",
          layers: {},
          paletteClass: "wasteland_grime",
          matchesPhysrep: true,
        })
        .returning();
      await db.insert(schema.playerCharacterSelections).values({
        playerId: player!.id,
        characterId: character!.id,
      });

      const response = await access({
        userIdentifier: "selected@example.com",
        playUri: room,
        characterTextureIds: ["male1", "no-such-texture"],
      });
      const body = response.json();
      expect(body.username).toBe("Selected Cook");
      expect(body.userUuid).toBe(gameUserUuid);
      expect(body.uuidForOthers).toBe(gameUserUuid);
      expect(verifyRoomToken(body.userRoomToken, config.roomTokenSecret, Date.now())).toMatchObject(
        {
          uid: "canonical-oidc-sub-selected",
          sessionVersion: 0,
        },
      );
      expect(
        verifyRoomToken(body.userRoomToken, config.avatarInternalToken, Date.now()),
      ).toBeNull();
      expect(body.characterTextures).toEqual([
        characterWokaTexture(
          character!.id,
          {
            playUrl: config.playUrl,
            publicMapStorageUrl: config.publicMapStorageUrl,
            avatarPublicUrl: config.avatarPublicUrl,
            avatarCacheSigningKey: config.avatarInternalToken,
          },
          await publicAvatarVersion(appearance!.updatedAt),
        ),
      ]);
    });

    it("should give others an id that is no email address, whatever is stored", async () => {
      const email = "early-owner@example.com";
      const [player] = await db
        .insert(schema.players)
        .values({
          authentikSub: "early-owner",
          gameUserUuid: email,
          email,
          displayName: "Early",
        })
        .returning();
      await createReadyCharacter(player!.id, "Early Owner");
      const body = (await access({ userIdentifier: email, playUri: room })).json();
      expect(body.userUuid).toBe(email);
      expect(body.uuidForOthers).toBe(player!.id);
    });

    it("should deny room-token issuance until a revoked or inactive identity signs in again", async () => {
      const [player] = await db
        .insert(schema.players)
        .values({
          authentikSub: "session-authority@example.com",
          email: "session-authority@example.com",
          displayName: "Session Authority",
          roomTokenVersion: 3,
          roomTokenReauthRequired: true,
          roomTokenReauthAfter: new Date(),
        })
        .returning();
      await createReadyCharacter(player!.id, "Session Authority Cook");

      const revoked = await access({
        userIdentifier: player!.email,
        playUri: room,
      });
      expect(revoked.json()).toMatchObject({
        status: "error",
        type: "unauthorized",
        code: "IDENTITY_SESSION_UNAVAILABLE",
      });
      expect(revoked.json().userRoomToken).toBeUndefined();

      await db
        .update(schema.players)
        .set({
          identityActive: false,
          roomTokenReauthRequired: false,
          roomTokenReauthAfter: null,
        })
        .where(eq(schema.players.id, player!.id));
      const inactive = await access({
        userIdentifier: player!.email,
        playUri: room,
      });
      expect(inactive.json()).toMatchObject({
        status: "error",
        type: "unauthorized",
        code: "IDENTITY_SESSION_UNAVAILABLE",
      });
      expect(inactive.json().userRoomToken).toBeUndefined();
    });

    it("returns the game identity-denial envelope for an administrative authority tombstone", async () => {
      const [player] = await db
        .insert(schema.players)
        .values({
          authentikSub: "admin-room-audit-block-sub",
          email: "admin-room-audit-block@example.com",
          displayName: "Audit Blocked Player",
        })
        .returning();
      await db.insert(schema.playerAdminAudit).values({
        correlationId: "00000000-0000-4000-8000-0000000000a1",
        actorPlayerId: player!.id,
        targetPlayerId: player!.id,
        targetAuthentikSub: player!.authentikSub,
        action: "authentik.user.deactivate",
        outcome: "requested",
        before: { email: player!.email },
        after: null,
        reason: "Exercise the fail-closed room response",
      });

      const response = await access({
        userIdentifier: player!.email,
        playUri: room,
      });

      expect(response.statusCode).toBe(200);
      expect(response.headers["cache-control"]).toBe("private, no-store");
      expect(response.json()).toMatchObject({
        status: "error",
        type: "unauthorized",
        code: "IDENTITY_SESSION_UNAVAILABLE",
      });
      expect(response.json().userRoomToken).toBeUndefined();
    });

    it("should refresh avatar URLs for runtime policy and player authority without touching appearance", async () => {
      const [player] = await db
        .insert(schema.players)
        .values({
          authentikSub: "avatar-policy-freshness@example.com",
          email: "avatar-policy-freshness@example.com",
          displayName: "Avatar Policy Freshness",
        })
        .returning();
      const character = await createReadyCharacter(player!.id, "Policy Freshness Cook");
      const fixedAppearanceVersion = new Date("2026-07-18T12:34:56.000Z");
      const [appearance] = await db
        .update(schema.characterAppearance)
        .set({ updatedAt: fixedAppearanceVersion })
        .where(eq(schema.characterAppearance.characterId, character.id))
        .returning();
      const [policyRow] = await db
        .select()
        .from(schema.assetRegistry)
        .where(eq(schema.assetRegistry.manifestKey, "hair_afro"));
      expect(policyRow).toMatchObject({
        typeName: "hair",
        tier: "public",
        availabilityState: "live",
        moderationState: "live",
        healthStatus: "healthy",
      });
      const [safeFallback] = await db
        .select({ id: schema.assetRegistry.id })
        .from(schema.assetRegistry)
        .where(
          and(
            eq(schema.assetRegistry.assetType, "avatar_layer"),
            eq(schema.assetRegistry.typeName, policyRow!.typeName!),
            ne(schema.assetRegistry.id, policyRow!.id),
            eq(schema.assetRegistry.tier, "public"),
            eq(schema.assetRegistry.availabilityState, "live"),
            eq(schema.assetRegistry.moderationState, "live"),
            eq(schema.assetRegistry.healthStatus, "healthy"),
          ),
        )
        .limit(1);
      expect(safeFallback).toBeDefined();

      const urls = {
        playUrl: config.playUrl,
        publicMapStorageUrl: config.publicMapStorageUrl,
        avatarPublicUrl: config.avatarPublicUrl,
        avatarCacheSigningKey: config.avatarInternalToken,
      };
      const accessForPlayer = () =>
        access({
          userIdentifier: player!.email,
          playUri: room,
        });

      try {
        const initialVersion = await avatarVersionFor(appearance!.updatedAt, "public");
        const initialResponse = await accessForPlayer();
        const initialTexture = characterWokaTexture(character.id, urls, initialVersion);
        expect(initialResponse.json().characterTextures).toEqual([initialTexture]);

        await db
          .update(schema.assetRegistry)
          .set({ tier: "staff", updatedAt: new Date() })
          .where(eq(schema.assetRegistry.id, policyRow!.id));
        const appearanceAfterPolicy = await db.query.characterAppearance.findFirst({
          where: eq(schema.characterAppearance.characterId, character.id),
        });
        expect(appearanceAfterPolicy!.updatedAt).toEqual(appearance!.updatedAt);

        const changedPublicVersion = await avatarVersionFor(appearance!.updatedAt, "public");
        expect(changedPublicVersion).not.toBe(initialVersion);
        const changedPublicResponse = await accessForPlayer();
        const changedPublicTexture = characterWokaTexture(character.id, urls, changedPublicVersion);
        expect(changedPublicResponse.json().characterTextures).toEqual([changedPublicTexture]);
        expect(changedPublicTexture.url).not.toBe(initialTexture.url);

        await db
          .update(schema.players)
          .set({ isStaff: true, updatedAt: new Date() })
          .where(eq(schema.players.id, player!.id));
        const staffVersion = await avatarVersionFor(appearance!.updatedAt, "staff");
        expect(staffVersion).not.toBe(changedPublicVersion);
        const staffResponse = await accessForPlayer();
        const staffTexture = characterWokaTexture(character.id, urls, staffVersion);
        expect(staffResponse.json()).toMatchObject({
          tags: ["admin", FIGURE_DIRECTOR_TAG, LIGHT_KEEPER_TAG],
          characterTextures: [staffTexture],
        });
        expect(staffTexture.url).not.toBe(changedPublicTexture.url);
        expect(
          (await db.query.characterAppearance.findFirst({
            where: eq(schema.characterAppearance.characterId, character.id),
          }))!.updatedAt,
        ).toEqual(appearance!.updatedAt);
      } finally {
        await db
          .update(schema.assetRegistry)
          .set({ tier: policyRow!.tier, updatedAt: policyRow!.updatedAt })
          .where(eq(schema.assetRegistry.id, policyRow!.id));
        await db
          .update(schema.players)
          .set({ isStaff: player!.isStaff, isGm: player!.isGm, updatedAt: player!.updatedAt })
          .where(eq(schema.players.id, player!.id));
      }
    });

    it("should refuse a selected character that has no saved appearance", async () => {
      const [player] = await db
        .insert(schema.players)
        .values({
          authentikSub: "no-appearance@example.com",
          email: "no-appearance@example.com",
          displayName: "No Appearance",
        })
        .returning();
      const [character] = await db
        .insert(schema.characters)
        .values({ playerId: player!.id, name: "Unfinished Cook" })
        .returning();
      await db.insert(schema.playerCharacterSelections).values({
        playerId: player!.id,
        characterId: character!.id,
      });

      const response = await access({
        userIdentifier: "no-appearance@example.com",
        playUri: room,
      });
      expect(response.json()).toMatchObject({
        status: "error",
        type: "redirect",
        urlToRedirect: `http://app.manytowns.localhost/characters/${character!.id}/appearance`,
      });
    });

    it("should ignore unknown client texture ids when a selected character has an appearance", async () => {
      const [player] = await db
        .insert(schema.players)
        .values({
          authentikSub: "texture@example.com",
          email: "texture@example.com",
          displayName: "Texture",
        })
        .returning();
      const character = await createReadyCharacter(player!.id, "Texture Cook");
      const appearance = await db.query.characterAppearance.findFirst({
        where: eq(schema.characterAppearance.characterId, character.id),
      });

      const response = await access({
        userIdentifier: "texture@example.com",
        playUri: room,
        characterTextureIds: ["male1", "no-such-texture"],
      });
      const body = response.json();
      expect(body.isCharacterTexturesValid).toBe(true);
      expect(body.characterTextures).toEqual([
        characterWokaTexture(
          character.id,
          {
            playUrl: config.playUrl,
            publicMapStorageUrl: config.publicMapStorageUrl,
            avatarPublicUrl: config.avatarPublicUrl,
            avatarCacheSigningKey: config.avatarInternalToken,
          },
          await publicAvatarVersion(appearance!.updatedAt),
        ),
      ]);
    });

    it("should map staff/GM flags to admin/editor tags", async () => {
      const [player] = await db
        .insert(schema.players)
        .values({
          authentikSub: "staff-sub",
          email: "staff@example.com",
          displayName: "Staffer",
          isStaff: true,
          isGm: true,
        })
        .returning();
      await createReadyCharacter(player!.id, "Staff Cook");

      const response = await access({
        userIdentifier: "staff@example.com",
        playUri: room,
      });
      const body = response.json();
      expect(body.tags).toEqual(["admin", "editor", FIGURE_DIRECTOR_TAG, LIGHT_KEEPER_TAG]);
    });

    it("allows game moderators to direct figures without making them platform admins", async () => {
      const [player] = await db
        .insert(schema.players)
        .values({
          authentikSub: "moderator-sub",
          email: "moderator@example.com",
          displayName: "Moderator",
          isGm: true,
        })
        .returning();
      await createReadyCharacter(player!.id, "Moderator Cook");
      const response = await access({ userIdentifier: "moderator@example.com", playUri: room });
      expect(response.json().tags).toEqual(["editor", FIGURE_DIRECTOR_TAG, LIGHT_KEEPER_TAG]);
    });

    it("should bootstrap configured platform admins and allow editing map-storage rooms", async () => {
      const [player] = await db
        .insert(schema.players)
        .values({
          authentikSub: "platform-admin@example.com",
          email: "platform-admin@example.com",
          displayName: "Platform Admin",
        })
        .returning();
      await createReadyCharacter(player!.id, "Platform Admin Cook");

      const response = await access({
        userIdentifier: "platform-admin@example.com",
        playUri: `${PLAY}/~/maps/demo/mainstreet.wam`,
      });
      expect(response.json()).toMatchObject({
        tags: ["admin", "editor", FIGURE_DIRECTOR_TAG, LIGHT_KEEPER_TAG],
        canEdit: true,
      });

      const promoted = await db.query.players.findFirst({
        where: eq(schema.players.id, player!.id),
      });
      expect(promoted?.isStaff).toBe(true);
      expect(promoted?.isGm).toBe(true);
    });
  });
}
