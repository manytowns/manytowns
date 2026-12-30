import sharp from "sharp";
import Fastify, { type FastifyInstance } from "fastify";
import { eq, schema, sql } from "@manytowns/db";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import type { ArtResponse } from "../../src/chat/rp-art.ts";
import { signRoomToken } from "../../src/room-token.ts";
import { app, config, db } from "../support/api-harness.ts";
import { registerManagerScopeGuards } from "../../src/routes/manager.ts";
import { registerArtIntakeRoutes } from "../../src/routes/manager/art-intake-routes.ts";

export function registerPlayerArtCases() {
  describe("player art", () => {
    let serial = 0;
    let sprite = "";
    let photo = "";
    let intake: FastifyInstance;

    beforeAll(async () => {
      const image = (width: number, height: number) =>
        sharp({ create: { width, height, channels: 4, background: "#a03020" } })
          .png()
          .toBuffer();
      const url = (bytes: Buffer) => `data:image/png;base64,${bytes.toString("base64")}`;
      sprite = url(await image(32, 64));
      photo = url(await image(300, 200));
      intake = Fastify();
      await intake.register(
        async (scope) => {
          registerManagerScopeGuards(scope, config, db);
          registerArtIntakeRoutes(scope, config, db);
        },
        { prefix: "/manager" },
      );
      await intake.ready();
    });
    afterAll(async () => intake?.close());

    async function seed(over: { isStaff?: boolean; isGm?: boolean; character?: string } = {}) {
      serial += 1;
      const { character, ...roles } = over;
      const email = `player-art-${serial}@example.test`;
      const [player] = await db
        .insert(schema.players)
        .values({
          authentikSub: `player-art-${serial}`,
          email,
          displayName: `Account ${serial}`,
          gameUserUuid: email,
          ...roles,
        })
        .returning();
      if (character) {
        const [made] = await db
          .insert(schema.characters)
          .values({ playerId: player!.id, name: character })
          .returning();
        await db
          .insert(schema.playerCharacterSelections)
          .values({ playerId: player!.id, characterId: made!.id });
      }
      return { player: player!, email };
    }

    const call = (email: string | null, url: string, payload?: object) =>
      app.inject({
        method: payload ? "POST" : "GET",
        url,
        ...(payload ? { payload } : {}),
        headers: email
          ? {
              "x-room-token": signRoomToken(email, config.roomTokenSecret, Date.now(), undefined, {
                roomId: "maps/millbrook.wam",
              }),
            }
          : {},
      });

    const submission = (over: object = {}) => ({
      name: "Old jukebox",
      artist: "",
      sit: "stand",
      permission: true,
      sprite,
      picture: photo,
      ...over,
    });

    const staffCall = (
      actor: Awaited<ReturnType<typeof seed>> | null,
      url: string,
      payload?: object,
      origin = config.appExternalUrl,
    ) =>
      intake.inject({
        method: payload ? "POST" : "GET",
        url,
        ...(payload ? { payload } : {}),
        headers: actor
          ? {
              "x-manytowns-proxy-assertion": config.proxyAssertionToken,
              "x-authentik-uid": actor.player.authentikSub,
              "x-authentik-email": actor.email,
              "x-authentik-username": actor.player.displayName,
              origin,
            }
          : {},
      });

    it("staff intake keeps entry, files and mutations behind the manager gate", async () => {
      const player = await seed();
      const staff = await seed({ isStaff: true });
      for (const url of [
        "/manager/assets/add",
        "/manager/assets/add/prop",
        "/manager/assets/add/pack",
        "/manager/assets/add/prop.json",
      ]) {
        expect((await staffCall(null, url)).statusCode).toBe(401);
        expect((await staffCall(player, url)).statusCode).toBe(403);
        const response = await staffCall(staff, url);
        expect(response.statusCode, response.body).toBe(200);
        expect(response.headers["x-frame-options"]).toBe("DENY");
      }
      expect(
        (
          await staffCall(
            staff,
            "/manager/assets/add/prop/send",
            submission(),
            "https://other.example.com",
          )
        ).statusCode,
      ).toBe(403);
      expect(await db.select().from(schema.playerArt)).toEqual([]);
    });

    it("staff intake retains upload ownership and Added art placement without making a registry prop", async () => {
      const owner = await seed({ isStaff: true });
      const other = await seed();
      const gm = await seed({ isGm: true });
      const count = async () =>
        (await db.execute(sql`select count(*)::int as n from asset_registry`)).rows[0];
      const before = await count();
      const sent = await staffCall(
        owner,
        "/manager/assets/add/prop/send",
        submission({ name: "Small shelf" }),
      );
      expect(sent.statusCode, sent.body).toBe(200);
      const id = sent.json<ArtResponse>().added!;
      const [row] = await db.select().from(schema.playerArt).where(eq(schema.playerArt.id, id));
      expect(row).toMatchObject({
        playerId: owner.player.id,
        name: "Small shelf",
        state: "approved",
        reviewedByPlayerId: owner.player.id,
      });
      expect(await count()).toEqual(before);
      expect((await place(owner.email, id)).statusCode).toBe(200);
      expect((await place(gm.email, id)).statusCode).toBe(200);
      expect((await place(other.email, id)).statusCode).toBe(403);
      expect((await call(other.email, `/chat/art/picture/${id}`)).statusCode).toBe(404);
      expect((await staffCall(gm, `/manager/assets/add/prop/picture/${id}`)).statusCode).toBe(200);
    });

    it("staff intake reviews the existing player submission without replacing its identity", async () => {
      const player = await seed();
      const staff = await seed({ isStaff: true });
      const id = await send(player.email, { name: "Small table" });
      expect((await seen(player.email, id))!.state).toBe("waiting");
      const reviewed = await staffCall(staff, "/manager/assets/add/prop/review", {
        id,
        approve: true,
      });
      expect(reviewed.statusCode, reviewed.body).toBe(200);
      const [row] = await db.select().from(schema.playerArt).where(eq(schema.playerArt.id, id));
      expect(row).toMatchObject({
        id,
        playerId: player.player.id,
        name: "Small table",
        state: "approved",
        reviewedByPlayerId: staff.player.id,
      });
      expect((await place(player.email, id)).statusCode).toBe(200);
    });

    async function send(email: string, over: object = {}): Promise<string> {
      const response = await call(email, "/chat/art/send", submission(over));
      expect(response.statusCode, response.body).toBe(200);
      return response.json<ArtResponse>().added!;
    }

    const seen = async (email: string, id: string) =>
      (await call(email, "/chat/art.json")).json<ArtResponse>().art.find((art) => art.id === id);

    const place = (playerIdentifier: string, id: string, collectionName = "Player Art") =>
      app.inject({
        method: "POST",
        url: "/internal/assets/props/placement-decision",
        headers: { authorization: `Bearer ${config.assetPolicyInternalToken}` },
        payload: { collectionName, manifestKey: `art:${id}`, playerIdentifier },
      });

    const inGame = async () =>
      (await call(null, "/editor-assets/art.json"))
        .json<{ collection: { id: string }[] }>()
        .collection.map((prefab) => prefab.id);

    afterEach(async () => {
      await db.delete(schema.playerArt);
    });

    it("keeps a player's picture waiting: listed for everyone, placeable by nobody", async () => {
      const sender = await seed({ character: "Rook" });
      const other = await seed();
      const staff = await seed({ isStaff: true });
      const id = await send(sender.email);

      expect(await seen(sender.email, id)).toMatchObject({
        name: "Old jukebox",
        by: "Rook",
        artist: null,
        state: "waiting",
        mine: true,
      });
      expect(await seen(other.email, id)).toMatchObject({
        by: "Rook",
        state: "waiting",
        mine: false,
      });

      for (const { email } of [sender, other, staff]) {
        expect((await place(email, id)).statusCode).toBe(403);
      }
      expect(await inGame()).toEqual([]);
      expect((await call(null, `/editor-assets/art/${id}.png`)).statusCode).toBe(404);
      const palette = await call(staff.email, "/editor-assets/art-palette.json");
      expect(palette.json()).toMatchObject({ toReview: 1, art: [] });
    });

    it("puts approved art in the game for its sender and for staff, and nobody else", async () => {
      const sender = await seed({ character: "Rook" });
      const other = await seed();
      const gm = await seed({ isGm: true });
      const id = await send(sender.email);
      const approved = await call(gm.email, "/chat/art/review", { id, approve: true });
      expect(approved.statusCode).toBe(200);

      expect((await place(sender.email, id)).json()).toEqual({
        schemaVersion: "prop-placement-decision@1",
        allowed: true,
      });
      expect((await place(gm.email, id)).statusCode).toBe(200);
      expect((await place(other.email, id)).statusCode).toBe(403);
      expect((await place(sender.email, id, "World Props")).statusCode).toBe(400);

      const collection = (await call(null, "/editor-assets/art.json")).json();
      expect(collection).toEqual({
        collectionName: "Player Art",
        tags: [],
        version: "1.0",
        collection: [
          {
            id: `art:${id}`,
            name: "Added art",
            tags: [],
            imagePath: `art/${id}.png`,
            direction: "Down",
            color: "",
            collisionGrid: [[0], [1]],
          },
        ],
      });
      const image = await call(null, `/editor-assets/art/${id}.png`);
      expect(image.headers["content-type"]).toBe("image/png");
      expect(await sharp(image.rawPayload).metadata()).toMatchObject({ width: 32, height: 64 });

      const palette = async (email: string) =>
        (await call(email, "/editor-assets/art-palette.json")).json();
      expect(await palette(sender.email)).toEqual({
        page: `${config.appExternalUrl}/chat/art`,
        label: "Your art",
        toReview: 0,
        art: [{ id: `art:${id}`, name: "Old jukebox" }],
      });
      expect(await palette(gm.email)).toMatchObject({
        label: "Added art",
        art: [{ id: `art:${id}`, name: "Old jukebox, by Rook" }],
      });
      expect(await palette(other.email)).toMatchObject({ art: [] });
    });

    it("never credits anybody by their email address, also where it was kept as one", async () => {
      const sender = await seed();
      const other = await seed({ isStaff: true });
      const first = sender.email.split("@")[0]!;
      for (const name of [sender.email, first]) {
        const { id: playerId } = sender.player;
        await db
          .update(schema.players)
          .set({ displayName: name })
          .where(eq(schema.players.id, playerId));
        const id = await send(sender.email);
        expect(await seen(other.email, id)).toMatchObject({ by: "A player" });
        await db
          .update(schema.playerArt)
          .set({ creditName: name, state: "approved", reviewedAt: new Date() })
          .where(eq(schema.playerArt.id, id));
        expect(await seen(other.email, id)).toMatchObject({ by: "A player" });
        const palette = await call(other.email, "/editor-assets/art-palette.json");
        expect(palette.json().art.map((one: { name: string }) => one.name)).toContain(
          "Old jukebox, by A player",
        );
      }
    });

    it("approves staff art as it arrives, credited to them", async () => {
      const staff = await seed({ isStaff: true, character: "Marlow" });
      const id = await send(staff.email, { artist: "Ada" });
      expect(await seen(staff.email, id)).toMatchObject({
        by: "Marlow",
        artist: "Ada",
        state: "approved",
        reviewedBy: staff.player.displayName,
      });
      expect((await place(staff.email, id)).statusCode).toBe(200);
    });

    it("records who reviewed it, and shows that to staff only", async () => {
      const sender = await seed();
      const staff = await seed({ isStaff: true });
      const id = await send(sender.email);
      await call(staff.email, "/chat/art/review", { id, approve: true });

      const [row] = await db.select().from(schema.playerArt).where(eq(schema.playerArt.id, id));
      expect(row!.reviewedByPlayerId).toBe(staff.player.id);
      expect(row!.reviewedAt).toBeInstanceOf(Date);
      expect(await seen(staff.email, id)).toMatchObject({ reviewedBy: staff.player.displayName });
      const mine = await call(sender.email, "/chat/art.json");
      expect(mine.body).not.toContain(staff.player.displayName);
      expect(await seen(sender.email, id)).not.toHaveProperty("reviewedBy");
    });

    it("tells only the sender why it was turned down, and takes a second try", async () => {
      const sender = await seed();
      const other = await seed();
      const staff = await seed({ isStaff: true });
      const id = await send(sender.email);
      const review = { id, approve: false };
      expect((await call(staff.email, "/chat/art/review", review)).statusCode).toBe(400);
      const reason = "It does not fit the setting.";
      await call(staff.email, "/chat/art/review", { ...review, reason });

      expect(await seen(sender.email, id)).toMatchObject({ state: "turned_down", reason });
      expect(await seen(other.email, id)).toBeUndefined();
      expect((await place(sender.email, id)).statusCode).toBe(403);

      // Somebody else naming it gets a picture of their own, not this one.
      expect(await send(other.email, { replaces: id })).not.toBe(id);
      expect(await send(sender.email, { replaces: id, name: "Older jukebox" })).toBe(id);
      expect(await seen(sender.email, id)).toMatchObject({
        name: "Older jukebox",
        state: "waiting",
        reason: null,
      });
    });

    it("lets only staff review and hide, and only once", async () => {
      const sender = await seed();
      const staff = await seed({ isStaff: true });
      const id = await send(sender.email);
      for (const [url, payload] of [
        ["/chat/art/review", { id, approve: true }],
        ["/chat/art/hide", { id, hidden: true }],
      ] as const) {
        expect((await call(sender.email, url, payload)).statusCode, url).toBe(403);
        expect((await call(null, url, payload)).statusCode, url).toBe(401);
      }
      await call(staff.email, "/chat/art/review", { id, approve: true });
      const again = await call(staff.email, "/chat/art/review", {
        id,
        approve: false,
        reason: "No",
      });
      expect(again.statusCode).toBe(409);
    });

    it("hides approved art from the game and brings it back", async () => {
      const sender = await seed();
      const other = await seed();
      const staff = await seed({ isStaff: true });
      const id = await send(sender.email);
      await call(staff.email, "/chat/art/review", { id, approve: true });
      await call(staff.email, "/chat/art/hide", { id, hidden: true });
      expect(await inGame()).toEqual([]);
      expect((await place(sender.email, id)).statusCode).toBe(403);
      expect(await seen(other.email, id)).toBeUndefined();
      expect(await seen(sender.email, id)).toMatchObject({ hidden: true });
      await call(staff.email, "/chat/art/hide", { id, hidden: false });
      expect(await inGame()).toEqual([`art:${id}`]);
    });

    it("lets a sender take back what never went in, and nothing else", async () => {
      const sender = await seed();
      const other = await seed();
      const staff = await seed({ isStaff: true });
      const id = await send(sender.email);
      expect((await call(other.email, "/chat/art/remove", { id })).statusCode).toBe(409);
      expect((await call(sender.email, "/chat/art/remove", { id })).statusCode).toBe(200);
      expect(await seen(staff.email, id)).toBeUndefined();

      const kept = await send(sender.email);
      await call(staff.email, "/chat/art/review", { id: kept, approve: true });
      expect((await call(sender.email, "/chat/art/remove", { id: kept })).statusCode).toBe(409);
    });

    it("shows the original picture to its sender and to staff", async () => {
      const sender = await seed();
      const other = await seed();
      const staff = await seed({ isStaff: true });
      const id = await send(sender.email);
      const url = `/chat/art/picture/${id}`;
      for (const { email } of [sender, staff]) {
        const picture = await call(email, url);
        expect(await sharp(picture.rawPayload).metadata()).toMatchObject({
          width: 300,
          height: 200,
        });
      }
      expect((await call(other.email, url)).statusCode).toBe(404);
      expect((await call(null, url)).statusCode).toBe(401);
    });

    it("sets what each sit blocks and what it draws over", async () => {
      const staff = await seed({ isStaff: true });
      for (const sit of ["flat", "wall", "table"]) await send(staff.email, { sit });
      const { collection } = (await call(null, "/editor-assets/art.json")).json<{
        collection: { depthOffset?: number; collisionGrid?: number[][] }[];
      }>();
      expect(collection.map((prefab) => prefab.depthOffset)).toEqual([-64, undefined, 33]);
      expect(collection.every((prefab) => prefab.collisionGrid === undefined)).toBe(true);
    });

    it("refuses what is not a finished sprite, and says why", async () => {
      const sender = await seed();
      const odd = await sharp({
        create: { width: 40, height: 64, channels: 4, background: "#a03020" },
      })
        .png()
        .toBuffer();
      const blank = await sharp({
        create: { width: 32, height: 32, channels: 4, background: "#00000000" },
      })
        .png()
        .toBuffer();
      const png = (bytes: Buffer) => `data:image/png;base64,${bytes.toString("base64")}`;
      for (const [over, message] of [
        [{ name: " \n " }, "Give it a name first."],
        [{ permission: false }, "permission to use it"],
        [{ sit: "hover" }, "Choose how it sits."],
        [{ sprite: "https://example.test/a.png" }, "one piece"],
        [{ sprite: png(odd) }, "could not be read"],
        [{ sprite: photo }, "could not be read"],
        [{ sprite: png(blank) }, "Nothing is left"],
        [{ picture: png(Buffer.from("not a picture")) }, "could not be read"],
      ] as const) {
        const response = await call(sender.email, "/chat/art/send", submission(over));
        expect(response.statusCode, message).toBe(400);
        expect(response.json<{ message: string }>().message).toContain(message);
      }
      expect(await db.select().from(schema.playerArt)).toEqual([]);
    });

    it("stops a player at ten waiting pictures", async () => {
      const sender = await seed();
      for (let sent = 0; sent < 10; sent += 1) await send(sender.email);
      const response = await call(sender.email, "/chat/art/send", submission());
      expect(response.statusCode).toBe(400);
      expect(response.json<{ message: string }>().message).toContain("10 pictures waiting");
    });
  });
}
