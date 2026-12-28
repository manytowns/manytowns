/** Claiming a home or shop, and what comes with it. */
import { randomUUID } from "node:crypto";
import { and, eq, isNull, schema } from "@manytowns/db";
import Fastify from "fastify";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { HomePanel } from "../../src/chat/rp-home.ts";
import type { BuiltDoor } from "@manytowns/wa-maps/src/plan/built-doors.ts";
import { answerKnock, createDoorService, hasDoorPass, knocksAt } from "../../src/doors.ts";
import { readHomeChanges, type Place } from "../../src/homes.ts";
import { createPlotClaimLifecycleService } from "../../src/plot-claim-lifecycle.ts";
import { createRoomProps } from "../../src/room-props.ts";
import { recordMapDoors } from "../../src/routes/manager/map-doors.ts";
import { registerHomeRoutes } from "../../src/routes/homes.ts";
import { copyFor } from "../../src/visitors/copies.ts";
import { config, db, PLAY } from "../support/api-harness.ts";
import { mapStorage } from "../support/map-storage.ts";

const ROOM = "maps/homes/street.wam";
const ROOM_URL = `${PLAY}/~/${ROOM}`;

const plot = (name: string, x: number, more: object = {}) => ({
  ...{ id: randomUUID(), name, x, y: 0, width: 320, height: 320 },
  properties: [
    { id: "f", type: "focusable" },
    {
      ...{ id: "p", type: "personalAreaPropertyData", ownerId: null },
      ...{ accessClaimMode: "dynamic", allowedTags: [] },
      ...more,
    },
  ],
});

export function registerHomeCases() {
  describe("homes and shops of a character's own", () => {
    let serial = 0;
    let world: Awaited<ReturnType<typeof street>>;
    type Person = Awaited<ReturnType<typeof person>>;

    async function person(name: string, over: { isStaff?: boolean } = {}) {
      serial += 1;
      const email = `homes-${serial}@example.test`;
      const [player] = await db
        .insert(schema.players)
        .values({
          ...{ authentikSub: `homes-${serial}`, email, displayName: `Homes ${serial}` },
          gameUserUuid: email,
          ...over,
        })
        .returning();
      const character = await another(player!.id, name);
      await play(player!.id, character.id);
      await db
        .insert(schema.playerRoomPresence)
        .values({ playerId: player!.id, roomUrl: ROOM_URL, lastAccessAt: new Date() });
      return { player: player!, character };
    }
    async function another(playerId: string, name: string) {
      const [character] = await db.insert(schema.characters).values({ playerId, name }).returning();
      return character!;
    }
    const play = (playerId: string, characterId: string) =>
      db
        .insert(schema.playerCharacterSelections)
        .values({ playerId, characterId })
        .onConflictDoUpdate({
          target: schema.playerCharacterSelections.playerId,
          set: { characterId },
        });

    async function street() {
      const areas = [
        plot("cottage", 0),
        plot("cabin", 640),
        plot("store", 1280),
        plot("office", 1920, { accessClaimMode: "static" }),
        { id: randomUUID(), name: "square", x: 0, y: 640, width: 9, height: 9, properties: [] },
      ];
      const storage = mapStorage(ROOM, {
        areas,
        entities: {},
        vendor: { manytowns: { plotType: "home", plotTypes: { store: "shop" } } },
      });
      await db.insert(schema.doors).values(
        ["cottage", "store"].map((name) => ({
          ...{ name: "Empty", roomPath: ROOM, areaName: `${name}-door` },
          ...{ unlocked: true, shutsAfterSeconds: 20 },
        })),
      );
      const app = Fastify();
      let who: Person;
      let room = ROOM;
      registerHomeRoutes(app, config, db, {
        resolveSession: async () => ({ player: who.player, roomId: room, roomUrl: ROOM_URL }),
        plotClaims: createPlotClaimLifecycleService(db, config, { fetchImpl: storage.fetchImpl }),
        fetchImpl: storage.fetchImpl,
      });
      const idOf = (name: string) => areas.find((area) => area.name === name)!.id;
      const ask = async (as: Person, url: string, payload?: object, from = ROOM) => {
        who = as;
        room = from;
        return app.inject({ method: payload ? "POST" : "GET", url, ...(payload && { payload }) });
      };
      return {
        storage,
        idOf,
        ask,
        places: async (as: Person) =>
          (await ask(as, "/editor-assets/homes")).json<{ places: Place[] }>().places,
        claim: (as: Person, name: string) => ask(as, "/editor-assets/homes", { place: idOf(name) }),
        panel: (as: Person, name: string, what = ".json", payload?: object) =>
          ask(as, `/chat/home${what}?place=${idOf(name)}`, payload),
        ownerOf: (name: string) =>
          storage.file().areas.find((area: { name: string }) => area.name === name).properties[1]
            .ownerId,
        props: createRoomProps(
          db,
          config,
          { items: [] } as unknown as Parameters<typeof createRoomProps>[2],
          storage.fetchImpl,
        ),
      };
    }
    const doorOf = async (name: string) =>
      (await db.query.doors.findFirst({ where: eq(schema.doors.areaName, `${name}-door`) }))!;

    beforeEach(async () => {
      world = await street();
    });
    afterEach(async () => {
      await db.delete(schema.homes);
      // Claims are kept for good; an ended one is out of the way.
      await db
        .update(schema.plotClaims)
        .set({ releasedAt: new Date(Date.now() + 1000) })
        .where(and(eq(schema.plotClaims.roomPath, ROOM), isNull(schema.plotClaims.releasedAt)));
      await db.delete(schema.doors).where(eq(schema.doors.roomPath, ROOM));
      await db.delete(schema.playerRoomPresence);
    });

    it("gives a claimed home its owner, its door and a name", async () => {
      const [ana, ben] = [await person("Ana"), await person("Ben")];
      expect(
        (await world.places(ana)).map(({ area, kind, isFree }) => [area, kind, isFree]),
      ).toEqual([
        ["cottage", "home", true],
        ["cabin", "home", true],
        ["store", "shop", true],
        ["office", "home", false],
      ]);
      const answer = await world.claim(ana, "cottage");
      expect(answer.statusCode, answer.body).toBe(200);
      expect(world.ownerOf("cottage")).toBe(ana.player.gameUserUuid);
      const door = await doorOf("cottage");
      expect(door).toMatchObject({ name: "Ana's home", unlocked: true });
      expect(await db.query.doorPeople.findMany()).toMatchObject([
        { doorId: door.id, characterId: ana.character.id, role: "owner" },
      ]);

      const [mine] = await world.places(ana);
      expect(mine).toMatchObject({ isMine: true, isTaken: true, door: "cottage-door" });
      const [theirs] = await world.places(ben);
      expect(theirs).toMatchObject({ isMine: false, isFree: false, name: "Ana's home" });
      // Whose it is stays between the owner and staff.
      expect(JSON.stringify(theirs)).not.toContain(ana.player.displayName);
      expect((await world.panel(ben, "cottage")).statusCode).toBe(403);
      expect((await world.claim(ben, "cottage")).json().message).toContain("already lives here");
    });

    it("allows one home and one shop to a character, and staff can hand out more", async () => {
      const [ana, staff] = [await person("Ana"), await person("Sam", { isStaff: true })];
      await world.claim(ana, "cottage");
      const second = await world.claim(ana, "cabin");
      expect(second.statusCode).toBe(409);
      expect(second.json().message).toContain("You already have a home: Ana's home");
      expect(world.ownerOf("cabin")).toBeNull();
      expect((await world.claim(ana, "store")).statusCode).toBe(200);
      expect((await world.claim(ana, "office")).statusCode).toBe(403);

      expect((await world.panel(ana, "cabin", "/hand", { to: "Ana" })).statusCode).toBe(403);
      const handed = await world.panel(staff, "cabin", "/hand", { to: "ana" });
      expect(handed.json<HomePanel>()).toMatchObject({ owner: { character: "Ana" } });
      expect(world.ownerOf("cabin")).toBe(ana.player.gameUserUuid);
    });

    it("claims nothing when the map does not answer, or somebody was quicker", async () => {
      const ana = await person("Ana");
      world.storage.state.refuseNext = 1;
      expect((await world.claim(ana, "cottage")).statusCode).toBe(409);
      expect(await db.query.homes.findMany()).toEqual([]);
      expect(await doorOf("cottage")).toMatchObject({ name: "Empty" });
      expect((await world.claim(ana, "cottage")).statusCode).toBe(200);
    });

    it("lets one of two people who press at once have it", async () => {
      const [ana, ben] = [await person("Ana"), await person("Ben")];
      const both = await Promise.all([world.claim(ana, "cottage"), world.claim(ben, "cottage")]);
      expect(both.map(({ statusCode }) => statusCode).sort()).toEqual([200, 409]);
      expect(await db.query.homes.findMany()).toHaveLength(1);
    });

    it("takes over a home claimed before homes had doors", async () => {
      const ana = await person("Ana");
      const uuid = ana.player.gameUserUuid!;
      world.storage.file().areas[0].properties[1].ownerId = uuid;
      await db.insert(schema.plotClaims).values({
        ...{ roomPath: ROOM, areaId: world.idOf("cottage"), areaName: "cottage" },
        ...{ playerId: ana.player.id, plotType: "home" },
      });
      expect((await world.places(ana))[0]).toMatchObject({ isFree: true, isMine: false });
      expect((await world.claim(ana, "cottage")).statusCode).toBe(200);
      const claims = await db.query.plotClaims.findMany({
        where: eq(schema.plotClaims.playerId, ana.player.id),
      });
      expect(claims).toHaveLength(1);
      expect((await world.places(ana))[0]).toMatchObject({ isMine: true });
    });

    it("opens the door as its owner says", async () => {
      const [ana, ben, cat] = [await person("Ana"), await person("Ben"), await person("Cat")];
      await world.claim(ana, "cottage");
      const service = createDoorService(db, {});
      const tries = async (who: Person) =>
        (await service.open(who.player, await doorOf("cottage"))).state;
      const says = async (letsIn: string) =>
        expect((await world.panel(ana, "cottage", "/save", { letsIn })).statusCode).toBe(200);
      const door = await doorOf("cottage");
      await db
        .insert(schema.doorPeople)
        .values({ doorId: door.id, characterId: ben.character.id, role: "key" });

      expect([await tries(ana), await tries(ben), await tries(cat)]).toEqual(Array(3).fill("open"));
      await says("keys");
      expect([await tries(ana), await tries(ben), await tries(cat)]).toEqual([
        ...["open", "open", "locked"],
      ]);
      await says("owner");
      expect([await tries(ana), await tries(ben), await tries(cat)]).toEqual([
        ...["open", "locked", "locked"],
      ]);
      // Whoever is inside gets out.
      expect((await service.open(ben.player, door, { inside: true })).state).toBe("open");
      const { keys } = (await world.panel(ana, "cottage")).json<HomePanel>();
      expect(keys).toEqual({ door: door.id, holders: ["Ben"] });
    });

    describe("a home that is a room of its own", () => {
      const TOWN = "maps/homes/town.wam";
      const inTown = async (values: Partial<typeof schema.doors.$inferInsert> = {}) => {
        const [door] = await db
          .insert(schema.doors)
          .values({
            ...{ name: "The hut", roomPath: TOWN, areaName: "The hut", targetPath: ROOM },
            ...{ unlocked: true, ...values },
          })
          .returning();
        return door!;
      };
      const theDoor = async (id: string) =>
        (await db.query.doors.findFirst({ where: eq(schema.doors.id, id) }))!;
      const service = () => createDoorService(db, {});
      const state = async (who: Person, id: string) =>
        (await service().open(who.player, await theDoor(id))).state;
      const mayEnter = (who: Person) => hasDoorPass(db, who.character.id, ROOM);
      /** Only this one can be claimed. */
      const alone = (name: string, more: object = {}) => {
        const file = world.storage.file();
        file.areas = file.areas.filter((area: { name: string }) =>
          [name, "square"].includes(area.name),
        );
        Object.assign(file.areas[0].properties[1], more);
      };
      afterEach(async () => {
        await db.delete(schema.doors).where(eq(schema.doors.targetPath, ROOM));
        await db.delete(schema.doorPasses).where(eq(schema.doorPasses.targetPath, ROOM));
      });

      it("is locked by its owner, from the town's side", async () => {
        alone("cabin");
        const { id } = await inTown();
        const [ana, ben, cat] = [await person("Ana"), await person("Ben"), await person("Cat")];
        // Anybody looks round it while it is empty.
        expect([await state(ana, id), await state(cat, id)]).toEqual(["open", "open"]);
        expect((await world.claim(ana, "cabin")).statusCode).toBe(200);
        expect(await theDoor(id)).toMatchObject({ name: "Ana's home", unlocked: true });
        await db
          .insert(schema.doorPeople)
          .values({ doorId: id, characterId: ben.character.id, role: "key" });
        await state(ben, id);

        const save = (changes: object) => world.panel(ana, "cabin", "/save", changes);
        const shut = await save({ letsIn: "keys" });
        expect(shut.json<HomePanel>().keys).toEqual({ door: id, holders: ["Ben"] });
        // Cat was in before. That doesn't let them in again.
        expect(await mayEnter(cat)).toBe(false);
        expect([await state(ana, id), await state(ben, id), await state(cat, id)]).toEqual([
          ...["open", "open", "locked"],
        ]);
        await save({ letsIn: "owner", name: "Nest" });
        expect([await mayEnter(ana), await mayEnter(ben)]).toEqual([true, false]);
        expect([await state(ana, id), await state(ben, id)]).toEqual(["open", "locked"]);
        expect(await theDoor(id)).toMatchObject({ name: "Nest" });

        // Whoever lives there opens to a knock.
        await service().knock(cat.player, await theDoor(id));
        const [knock] = await knocksAt(db, ROOM, ana.player.id, {});
        expect(knock).toMatchObject({ door: "Nest", who: "Cat" });
        await answerKnock(db, ana.player, ROOM, knock!.id);
        expect(await mayEnter(cat)).toBe(true);

        await world.panel(ana, "cabin", "/end", {});
        expect(await theDoor(id)).toMatchObject({ name: "Empty home", unlocked: true });
        expect(await state(ben, id)).toBe("open");
      });

      it("starts the way its map says", async () => {
        alone("cabin", { letsIn: "keys" });
        const { id } = await inTown();
        // Somebody without an account has the town alone, with a door of their own to the same room.
        await inTown({ roomPath: copyFor(randomUUID(), TOWN) });
        const [ana, ben] = [await person("Ana"), await person("Ben")];
        await state(ana, id);
        await state(ben, id);
        await world.claim(ana, "cabin");
        expect((await world.panel(ana, "cabin")).json<HomePanel>().letsIn).toBe("keys");
        expect([await mayEnter(ana), await mayEnter(ben)]).toEqual([true, false]);
        expect(await state(ben, id)).toBe("locked");
      });

      it("has no lock where one would shut out others, or is not its owner's to have", async () => {
        const ana = await person("Ana");
        const claimed = async (name: string) => {
          expect((await world.claim(ana, name)).statusCode).toBe(200);
          const { letsIn } = (await world.panel(ana, name)).json<HomePanel>();
          const [home] = await db.query.homes.findMany();
          await world.panel(ana, name, "/end", {});
          return { letsIn, doorId: home!.doorId };
        };
        const none = { letsIn: "anyone", doorId: null };
        // Others live in this house too.
        const { id } = await inTown();
        expect(await claimed("cabin")).toEqual(none);
        alone("cabin", { letsIn: "keys" });
        expect(await claimed("cabin")).toEqual({ letsIn: "keys", doorId: id });
        // A second way in would stay open.
        const back = await inTown({ areaName: "back" });
        expect(await claimed("cabin")).toEqual(none);
        await db.delete(schema.doors).where(eq(schema.doors.id, back.id));
        const set = (values: Partial<typeof schema.doors.$inferInsert>) =>
          db.update(schema.doors).set(values).where(eq(schema.doors.id, id));
        await set({ opensFor: [{ kind: "trade", value: "miller" }] });
        expect(await claimed("cabin")).toEqual(none);
        // Staff keep a guest list for this one.
        await set({ opensFor: [], unlocked: false });
        const guest = { doorId: id, characterId: ana.character.id, role: "guest" as const };
        await db.insert(schema.doorPeople).values(guest);
        expect(await claimed("cabin")).toEqual(none);
        expect(await db.query.doorPeople.findMany()).toMatchObject([guest]);
      });

      it("shows whose it is at the door outside, to everybody there", async () => {
        alone("store");
        await db.delete(schema.doors).where(eq(schema.doors.areaName, "store-door"));
        await inTown();
        const [ana, ben] = [await person("Ana"), await person("Ben")];
        await world.claim(ana, "store");
        await world.panel(ana, "store", "/save", { isOpen: true, offers: "Rope" });
        const outside = async (who: Person) =>
          (await world.ask(who, "/editor-assets/homes?only=doors", undefined, TOWN)).json();
        const sign = { isOpen: true, offers: "Rope" };
        const plaque = { door: "The hut", name: "Ana's shop", sign };
        expect(await outside(ana)).toMatchObject({
          places: [],
          behind: [{ ...plaque, isMine: true }],
        });
        expect((await outside(ben)).behind).toEqual([{ ...plaque, isMine: false }]);
        expect((await world.ask(ben, "/editor-assets/homes")).json().behind).toEqual([]);
      });

      it("keeps its door, name and keys when its map is built again", async () => {
        alone("cabin");
        const [ana, ben] = [await person("Ana"), await person("Ben")];
        const [plan] = await db
          .insert(schema.mapPlans)
          .values({ slug: `homes-${ana.player.id}`, name: "Homes", plan: {} })
          .returning();
        const built: BuiltDoor = {
          ...{ key: "door-1", name: "The hut", opensFor: [], roomPath: TOWN },
          ...{ areaName: "The hut", targetPath: ROOM, targetEntry: null, locksInside: false },
          ...{ shutsAfterSeconds: null, sound: "wood", isHome: true, hidden: null },
        };
        const build = (over: Partial<BuiltDoor> = {}) =>
          db.transaction((tx) =>
            recordMapDoors(tx as unknown as typeof db, plan!.id, [{ ...built, ...over }]),
          );
        const onMap = async () =>
          (await db.query.doors.findFirst({ where: eq(schema.doors.mapPlanId, plan!.id) }))!;
        try {
          // They lived there before it had a lock.
          await world.claim(ana, "cabin");
          await build();
          expect(await onMap()).toMatchObject({ name: "Ana's home", unlocked: true });
          await world.panel(ana, "cabin", "/save", { letsIn: "keys", name: "Nest" });
          const { id } = await onMap();
          await db
            .insert(schema.doorPeople)
            .values({ doorId: id, characterId: ben.character.id, role: "key" });
          await build({ areaName: "The other hut" });
          expect(await onMap()).toMatchObject({ id, name: "Nest", unlocked: false });
          expect([await state(ana, id), await state(ben, id)]).toEqual(["open", "open"]);
          // Staff lead that door somewhere else: it isn't Ana's to open and shut any more.
          await build({ targetPath: "maps/homes/hall.wam", isHome: false });
          expect(await onMap()).toMatchObject({ id, name: "The hut", unlocked: false });
          expect(await db.query.doorPeople.findMany()).toEqual([]);
          expect((await world.panel(ana, "cabin", "/save", { letsIn: "owner" })).statusCode).toBe(
            409,
          );
        } finally {
          await db.delete(schema.mapPlans).where(eq(schema.mapPlans.id, plan!.id));
        }
      });
    });

    it("shows the name and the sign to everybody", async () => {
      const [ana, ben] = [await person("Ana"), await person("Ben")];
      await world.claim(ana, "store");
      const changes = { name: "  The Rusty\n Nail ", isOpen: true, offers: "Knives, mended" };
      await world.panel(ana, "store", "/save", changes);
      expect((await world.places(ben))[2]).toMatchObject({
        name: "The Rusty Nail",
        sign: { isOpen: true, offers: "Knives, mended" },
      });
      expect(await doorOf("store")).toMatchObject({ name: "The Rusty Nail" });
      const notTheirs = await world.panel(ben, "store", "/save", { name: "Ben's" });
      expect(notTheirs.statusCode).toBe(403);
    });

    it("gives a place up with its keys, and leaves what is inside", async () => {
      const [ana, ben] = [await person("Ana"), await person("Ben")];
      await world.claim(ana, "cottage");
      await world.panel(ana, "cottage", "/save", { letsIn: "owner", name: "Nest" });
      world.storage.file().entities.bed = { x: 32, y: 32 };
      expect((await world.panel(ben, "cottage", "/end", {})).statusCode).toBe(403);
      const ended = await world.panel(ana, "cottage", "/end", {});
      expect(ended.json(), ended.body).toEqual({ ended: true });
      expect(world.ownerOf("cottage")).toBeNull();
      expect(world.storage.file().entities.bed).toBeDefined();
      expect(await doorOf("cottage")).toMatchObject({ name: "Empty home", unlocked: true });
      expect(await db.query.doorPeople.findMany()).toEqual([]);
      expect((await world.claim(ben, "cottage")).statusCode).toBe(200);
    });

    it("lets staff see whose a place is, clear its words and end the claim", async () => {
      const [ana, staff] = [await person("Ana"), await person("Sam", { isStaff: true })];
      await world.claim(ana, "store");
      await world.panel(ana, "store", "/save", { name: "Something foul", offers: "Foul things" });
      expect((await world.panel(ana, "store")).json<HomePanel>().owner).toBeNull();
      expect((await world.panel(staff, "store")).json<HomePanel>()).toMatchObject({
        owner: { character: "Ana", player: ana.player.displayName },
        plainName: "Ana's shop",
        keys: null,
      });
      // Staff don't furnish or name it in the owner's stead.
      expect((await world.panel(staff, "store", "/save", { name: "X" })).statusCode).toBe(403);
      await world.panel(staff, "store", "/clear", {});
      expect((await world.places(ana))[2]).toMatchObject({
        name: "Ana's shop",
        sign: { offers: "" },
      });
      expect((await world.panel(staff, "store", "/end", {})).json().message).toContain("Say why");
      const ended = await world.panel(staff, "store", "/end", { reason: "Gone for a year." });
      expect(ended.statusCode, ended.body).toBe(200);
      expect(world.ownerOf("store")).toBeNull();
    });

    it("goes by the session for who is staff, as at the demo's desk", async () => {
      const [ana, guest] = [await person("Ana"), await person("Guest")];
      await world.claim(ana, "store");
      const atDesk = { ...guest, player: { ...guest.player, isStaff: true } };
      const why = { reason: "Shown to somebody." };
      expect((await world.panel(guest, "store", "/end", why)).statusCode).toBe(403);
      expect((await world.panel(atDesk, "store", "/end", why)).statusCode).toBe(200);
      const handed = await world.panel(atDesk, "store", "/hand", { to: "Ana" });
      expect(handed.json<HomePanel>().owner?.character).toBe("Ana");
    });

    it("keeps a place one character's, also from the same player's others", async () => {
      const ana = await person("Ana");
      await world.claim(ana, "cottage");
      const file = world.storage.file();
      file.entities.bed = { x: 32, y: 32, prefabRef: { collectionName: "c", id: "bed" } };
      const other = await another(ana.player.id, "Other");
      await play(ana.player.id, other.id);
      expect((await world.places(ana))[0]).toMatchObject({ isMine: false, isFree: false });
      expect((await world.places(ana))[1]).toMatchObject({ isFree: true });
      const remove = { do: "remove", id: "bed" } as const;
      await expect(world.props.change(ana.player, ROOM, remove)).rejects.toThrow("your home");
      await play(ana.player.id, ana.character.id);
      await world.props.change(ana.player, ROOM, remove);
      expect(world.storage.file().entities.bed).toBeUndefined();
    });

    it("acts only for somebody who is there", async () => {
      const ana = await person("Ana");
      await db.delete(schema.playerRoomPresence);
      expect((await world.claim(ana, "cottage")).statusCode).toBe(403);
    });

    it("reads only changes that make sense", () => {
      expect(readHomeChanges({ name: "\u202eNest\u0000", more: 1 })).toEqual({ name: "Nest" });
      expect(readHomeChanges({ name: "x".repeat(99) })?.name).toHaveLength(40);
      expect(readHomeChanges({ offers: "" })).toEqual({ offers: "" });
      for (const bad of [null, {}, { name: " " }, { letsIn: "me" }, { isOpen: 1 }, { offers: 3 }])
        expect(readHomeChanges(bad)).toBeNull();
    });
  });
}
