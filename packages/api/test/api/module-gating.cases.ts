import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq, schema } from "@manytowns/db";
import { moduleDoorPath } from "../../src/world-registry.ts";
import { PRIVATE_ROOM_TAG } from "../../src/doors.ts";
import { LIGHT_KEEPER_TAG } from "../../../wa-maps/src/light/room-light.ts";
import { FIGURE_DIRECTOR_TAG } from "../../../../rpgjs/src/shared/placed-figures.ts";
import { createReadyCharacter } from "../support/api-fixtures.ts";
import { app, db, PLAY, TOKEN } from "../support/api-harness.ts";
import { seedHostedGame } from "../support/hosted-game.ts";

export function registerModuleGatingCases() {
  describe("module room gating", () => {
    const gatedRoom = `${PLAY}/~/${moduleDoorPath(1)}`;
    const otherGatedRoom = `${PLAY}/~/${moduleDoorPath(2)}`;
    const laterRoom = `${PLAY}/~/${moduleDoorPath(3)}`;
    const emptyRoom = `${PLAY}/~/${moduleDoorPath(4)}`;
    const openRoom = `${PLAY}/~/maps/interiors/shelter.wam`;
    const PLAYER = "signed@example.com";
    const RUNNER = "gm@example.com";
    const STRANGER = "ready-nosignup@example.com";
    const STAFF = "module-staff@example.com";
    let gameId: string;
    let stationId: string;

    const access = async (userIdentifier: string, playUri: string) => {
      const response = await app.inject({
        method: "GET",
        url: `/api/room/access?userIdentifier=${encodeURIComponent(userIdentifier)}&playUri=${encodeURIComponent(playUri)}`,
        headers: { authorization: TOKEN },
      });
      expect(response.statusCode).toBe(200);
      return response.json();
    };

    async function seedPlayer(email: string, name: string, isStaff = false) {
      const [player] = await db
        .insert(schema.players)
        .values({ authentikSub: `sub-${email}`, email, displayName: name, isStaff })
        .returning();
      const character = await createReadyCharacter(player!.id, `${name} Cook`);
      return { playerId: player!.id, characterId: character.id };
    }

    beforeAll(async () => {
      const runner = await seedPlayer(RUNNER, "Gate Runner");
      const player = await seedPlayer(PLAYER, "Signed");
      await seedPlayer(STRANGER, "Ready No Signup");
      await seedPlayer(STAFF, "Module Staff", true);
      const { game, moduleId } = await seedHostedGame(db, [
        { name: "Test Station", startsIn: -10, door: 1, gmPlayerId: runner.playerId },
        { name: "Other Station", startsIn: -5, door: 2, gmPlayerId: player.playerId },
        { name: "Late Station", startsIn: 300, door: 3, doorPinned: true },
      ]);
      gameId = game.id;
      stationId = moduleId("Test Station");
      await db.insert(schema.moduleSignups).values([
        { moduleId: stationId, characterId: player.characterId },
        { moduleId: moduleId("Late Station"), characterId: player.characterId },
        { moduleId: moduleId("Other Station"), characterId: runner.characterId },
      ]);
    });
    afterAll(async () => {
      await db.delete(schema.events).where(eq(schema.events.id, gameId));
    });

    it("admits a player with a signed-up character", async () => {
      const admitted = await access(PLAYER, gatedRoom);
      expect(admitted.status).toBe("ok");
      // Other players are not told which module somebody is in.
      expect(admitted.tags).toContain(PRIVATE_ROOM_TAG);
    });

    it("refuses a player without a signup", async () => {
      expect(await access(STRANGER, gatedRoom)).toMatchObject({
        status: "error",
        type: "unauthorized",
        code: "MODULE_SIGNUP_REQUIRED",
      });
    });

    it("tells a signed-up player to come back when it is too early", async () => {
      expect(await access(PLAYER, laterRoom)).toMatchObject({
        type: "unauthorized",
        code: "MODULE_NOT_OPEN_YET",
      });
    });

    it("refuses a room with nothing behind it, to everybody but staff", async () => {
      expect(await access(PLAYER, emptyRoom)).toMatchObject({
        type: "unauthorized",
        code: "MODULE_ROOM_EMPTY",
      });
      expect((await access(STAFF, emptyRoom)).status).toBe("ok");
    });

    it("admits the runner without a signup, as editor of that room only", async () => {
      const own = await access(RUNNER, gatedRoom);
      expect(own).toMatchObject({ status: "ok", canEdit: true });
      expect(own.tags).toEqual(expect.arrayContaining(["editor", LIGHT_KEEPER_TAG]));
      expect(own.tags).not.toContain(FIGURE_DIRECTOR_TAG);
      for (const room of [openRoom, otherGatedRoom]) {
        const other = await access(RUNNER, room);
        expect(other).toMatchObject({ status: "ok", canEdit: false });
        expect(other.tags).not.toContain("editor");
        expect(other.tags).not.toContain(LIGHT_KEEPER_TAG);
      }
    });

    it("admits staff without a signup and leaves other rooms alone", async () => {
      expect((await access(STAFF, gatedRoom)).status).toBe("ok");
      const open = await access(STRANGER, openRoom);
      expect(open.status).toBe("ok");
      expect(open.tags).toEqual([]);
    });

    it("follows the schedule: an ended module's room shuts to its players", async () => {
      const save = (endedAt: Date | null) =>
        db.update(schema.modules).set({ endedAt }).where(eq(schema.modules.id, stationId));
      await save(new Date());
      expect((await access(PLAYER, gatedRoom)).code).toBe("MODULE_ROOM_EMPTY");
      await save(null);
      expect((await access(PLAYER, gatedRoom)).status).toBe("ok");
    });
  });
}
