/** What the api gives an NPC that stands in a room without an account or a browser. */
import { randomUUID } from "node:crypto";
import { eq, schema } from "@manytowns/db";
import { describe, expect, it, vi } from "vitest";
import { createNpcStageService } from "../../src/npc-stage.ts";
import { findPlayerForGameModeration } from "../../src/player-management/moderation.ts";
import { TEST_REQUIRED_SECRETS } from "../internal-secret-fixture.ts";
import { app, config, db } from "../support/api-harness.ts";

const HEADERS = { authorization: `Bearer ${TEST_REQUIRED_SECRETS.NPC_SUPERVISOR_TOKEN}` };

async function seedNpc(roomPath = "/~/maps/millbrook.wam") {
  const key = `stage-${randomUUID().slice(0, 8)}`;
  const launchId = randomUUID();
  const [player] = await db
    .insert(schema.players)
    .values({
      authentikSub: `sub-${key}`,
      email: `${key}@npc.example.test`,
      displayName: key,
      isNpc: true,
      gameUserUuid: `wa-${key}`,
    })
    .returning();
  const [character] = await db
    .insert(schema.characters)
    .values({ playerId: player!.id, name: `Wick ${key}` })
    .returning();
  await db
    .insert(schema.characterAppearance)
    .values({ characterId: character!.id, skinTint: "light", layers: [] });
  await db.insert(schema.npcRuntimes).values({
    key,
    displayName: key,
    playerId: player!.id,
    characterId: character!.id,
    roomPath,
    scenarioKey: "wick-gate",
    enabled: true,
    state: "starting",
    supervisorLaunchId: launchId,
  });
  return { key, launchId, player: player!, character: character! };
}

const ask = (key: string, action: "presence" | "news" | "speech", payload: object) =>
  app.inject({
    method: "POST",
    url: `/internal/npc-runtimes/${key}/${action}`,
    headers: HEADERS,
    payload: { schemaVersion: `npc-runtime-${action}@1`, ...payload },
  });

export function registerNpcStageCases() {
  describe("NPC stage", () => {
    it("tells a launch who its NPC appears as and where", async () => {
      const npc = await seedNpc();
      const response = await ask(npc.key, "presence", { launchId: npc.launchId });

      expect(response.statusCode).toBe(200);
      expect(response.headers["cache-control"]).toBe("private, no-store");
      expect(response.json()).toMatchObject({
        name: npc.character.name,
        userUuid: npc.player.gameUserUuid,
        roomUrl: `${config.playUrl}/~/maps/millbrook.wam`,
        wamUrl: `${config.internalMapStorageUrl}/maps/millbrook.wam`,
        textures: [{ url: expect.stringContaining(npc.character.id) }],
      });
      const selection = await db.query.playerCharacterSelections.findFirst({
        where: eq(schema.playerCharacterSelections.playerId, npc.player.id),
      });
      expect(selection?.characterId).toBe(npc.character.id);
    });

    it("signs a line as the NPC's character, bound to its room", async () => {
      const npc = await seedNpc();
      const response = await ask(npc.key, "speech", {
        launchId: npc.launchId,
        message: "Mind the step.",
        x: 320,
        y: 480,
      });

      expect(response.statusCode).toBe(200);
      expect(response.json().wire).toMatchObject({
        verb: "say",
        body: "Mind the step.",
        persona: { name: npc.character.name },
        x: 320,
        y: 480,
        proof: { roomId: "maps/millbrook.wam", signature: expect.any(String) },
      });
    });

    it("tells a launch when it has no news to call", async () => {
      const npc = await seedNpc();
      const response = await ask(npc.key, "news", { launchId: npc.launchId });
      expect(response.json()).toEqual({ schemaVersion: "npc-runtime-news@1", calls: null });
    });

    it("writes lines to the town's transcript, and speaks even when that fails", async () => {
      const npc = await seedNpc();
      const keep = vi.fn(async () => {});
      const onWarning = vi.fn();
      const service = createNpcStageService(db, config, { icLog: { keep }, onWarning });
      const line = { message: "Evening.", x: 1, y: 2 };

      expect(await service.speak(npc.key, npc.launchId, line)).toMatchObject({
        ok: { persisted: true },
      });
      expect(keep).toHaveBeenCalledWith(npc.player.id, expect.any(String), {
        persona: expect.objectContaining({ name: npc.character.name }),
        verb: "say",
        body: "Evening.",
        x: 1,
        y: 2,
        txn: expect.any(String),
      });

      keep.mockRejectedValueOnce(new Error("the database is down"));
      expect(await service.speak(npc.key, npc.launchId, line)).toMatchObject({
        ok: { persisted: false, wire: { body: "Evening." } },
      });
      expect(onWarning).toHaveBeenCalledOnce();
    });

    it("answers only the supervisor", async () => {
      const npc = await seedNpc();
      const response = await app.inject({
        method: "POST",
        url: `/internal/npc-runtimes/${npc.key}/presence`,
        payload: { schemaVersion: "npc-runtime-presence@1", launchId: npc.launchId },
      });
      expect(response.statusCode).toBe(403);
    });

    it("refuses a launch that no longer owns the NPC", async () => {
      const npc = await seedNpc();
      for (const action of ["presence", "speech"] as const) {
        const response = await ask(npc.key, action, {
          launchId: randomUUID(),
          message: "Hello.",
          x: 0,
          y: 0,
        });
        expect(response.statusCode).toBe(409);
        expect(response.json()).toEqual({ error: "launch_superseded" });
      }
    });

    it("keeps an NPC off stage when staff disabled it, hold its seat, or banned it", async () => {
      const disabled = await seedNpc();
      const possessed = await seedNpc();
      const banned = await seedNpc();
      const gm = await seedNpc();
      await db
        .update(schema.npcRuntimes)
        .set({ enabled: false })
        .where(eq(schema.npcRuntimes.key, disabled.key));
      await db
        .update(schema.npcRuntimes)
        .set({
          possessedByPlayerId: gm.player.id,
          possessionStartedAt: new Date(),
          possessionExpiresAt: new Date(Date.now() + 60_000),
          possessionReason: "Running the scene",
        })
        .where(eq(schema.npcRuntimes.key, possessed.key));
      await db.insert(schema.playerBans).values({
        playerId: banned.player.id,
        scope: "world",
        reason: "test",
        issuedByPlayerId: gm.player.id,
      });

      const errors = [];
      for (const npc of [disabled, possessed, banned]) {
        const response = await ask(npc.key, "presence", { launchId: npc.launchId });
        expect(response.statusCode).toBe(409);
        errors.push(response.json().error);
      }
      expect(errors).toEqual(["runtime_not_eligible", "runtime_not_eligible", "npc_banned"]);
    });

    it("names what is missing or malformed", async () => {
      const bare = await seedNpc();
      await db
        .delete(schema.characterAppearance)
        .where(eq(schema.characterAppearance.characterId, bare.character.id));
      const cases = [
        [await ask(bare.key, "presence", { launchId: bare.launchId }), 409],
        [await ask("no-such-npc", "presence", { launchId: randomUUID() }), 404],
        [await ask(bare.key, "presence", { launchId: "nope" }), 400],
        [await ask(bare.key, "speech", { launchId: bare.launchId, message: " ", x: 0, y: 0 }), 400],
      ] as const;
      expect(cases.map(([response]) => response.json().error)).toEqual([
        "character_appearance_required",
        "runtime_not_found",
        "invalid_request",
        "invalid_speech",
      ]);
      for (const [response, status] of cases) expect(response.statusCode).toBe(status);
    });

    it("lets a report made in the room find the NPC's player", async () => {
      const npc = await seedNpc();
      const found = await findPlayerForGameModeration(db, `npc:${npc.player.gameUserUuid}`);
      expect(found?.id).toBe(npc.player.id);
    });
  });
}
