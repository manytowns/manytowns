import { eq, schema } from "@manytowns/db";
import { describe, expect, it } from "vitest";
import { buildApp } from "../../src/app.ts";
import type { GameParts } from "../../src/game/game.ts";
import type { InteractionPromptLayout } from "../../src/interaction-prompt.ts";
import { createReadyCharacter } from "../support/api-fixtures.ts";
import { app, config, db, PLAY, TOKEN } from "../support/api-harness.ts";

export function registerInteractionPromptCases() {
  describe("the touch action layout sent on room entry", () => {
    const enter = async (server: typeof app, who: string) => {
      const query = new URLSearchParams({
        userIdentifier: who,
        playUri: `${PLAY}/_/global/example.com/map.tmj`,
      });
      return (
        await server.inject({
          url: `/api/room/access?${query}`,
          headers: { authorization: TOKEN },
        })
      ).json();
    };
    const player = async (who = `cook-${crypto.randomUUID()}@example.com`) => {
      const [row] = await db
        .insert(schema.players)
        .values({ authentikSub: who, email: "", displayName: "Cook" })
        .returning();
      await createReadyCharacter(row!.id, "Cook");
      return row!;
    };

    it("sends the engine default to an ordinary player", async () => {
      const cook = await player();
      expect(await enter(app, cook.authentikSub)).toMatchObject({
        status: "ok",
        isGuest: false,
        isVisitor: false,
        interactionPromptLayout: "bottom",
      });
    });

    it.each([
      { host: undefined, game: "thumb", expected: "thumb" },
      { host: "bottom", game: "thumb", expected: "bottom" },
      { host: "thumb", game: "bottom", expected: "thumb" },
    ] as const)(
      "sends $expected with host=$host and game=$game",
      async ({ host, game, expected }) => {
        const server = buildApp({
          config: { ...config, interactionPromptLayout: host },
          db,
          game: {
            name: "town",
            open: () => ({ ui: { interactionPrompt: { touchLayout: game } } }),
          },
        });
        try {
          const cook = await player();
          expect(await enter(server, cook.authentikSub)).toMatchObject({
            status: "ok",
            interactionPromptLayout: expected,
          });
        } finally {
          await server.close();
        }
      },
    );

    it("sends the same default to somebody without an account", async () => {
      const visitor = await player(`visitor:${crypto.randomUUID().replaceAll("-", "")}`);
      expect(await enter(app, visitor.authentikSub)).toMatchObject({
        status: "ok",
        isVisitor: true,
        interactionPromptLayout: "bottom",
      });
    });

    it("sends the same default to a welcomed guest", async () => {
      const home = "https://prompt.example.com";
      await db.insert(schema.otherWorlds).values({
        address: home,
        name: "Other town",
        runBy: "Other town staff",
        welcomes: true,
      });
      try {
        const guest = await player(`guest:${home}:${crypto.randomUUID()}`);
        await db.insert(schema.worldGuests).values({ playerId: guest.id, admittedBy: "invite" });
        expect(await enter(app, guest.authentikSub)).toMatchObject({
          status: "ok",
          isGuest: true,
          interactionPromptLayout: "bottom",
        });
      } finally {
        await db.delete(schema.otherWorlds).where(eq(schema.otherWorlds.address, home));
      }
    });

    it("refuses to start with an invalid game default", () => {
      const ui = { interactionPrompt: { touchLayout: "center" as InteractionPromptLayout } };
      expect(() =>
        buildApp({ config, db, game: { name: "town", open: (): GameParts => ({ ui }) } }),
      ).toThrow("ui.interactionPrompt.touchLayout");
    });
  });
}
