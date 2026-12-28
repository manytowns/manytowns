/** Placing, moving and removing props from inside a room. */
import { eq, schema } from "@manytowns/db";
import { beforeEach, describe, expect, it } from "vitest";
import { loadWorldPropManifest } from "../../src/asset-registry/prop-manifest.ts";
import { createRoomProps, readPropChange, type PropChange } from "../../src/room-props.ts";
import { signRoomToken } from "../../src/room-token.ts";
import { app, config, db } from "../support/api-harness.ts";
import { mapStorage } from "../support/map-storage.ts";

const ROOM = "maps/millbrook.wam";
const manifest = loadWorldPropManifest(
  new URL("../../../wa-maps/generated/prop-asset-manifest.json", import.meta.url),
);

export function registerRoomPropsCases() {
  describe("props placed from inside a room", () => {
    let serial = 0;
    const lamp = manifest.items.find(
      ({ geometry, class: kind }) => geometry.width === 1 && geometry.height === 2 && kind,
    )!;

    beforeEach(async () => {
      const live = { availabilityState: "live", moderationState: "live" } as const;
      await db
        .insert(schema.assetRegistry)
        .values({
          assetType: "world_prop",
          manifestKey: lamp.manifestKey,
          source: "staff",
          displayName: "Floor lamp",
          presentationCategory: "mt-fixtures",
          tags: [],
          ...live,
          publishedAt: new Date(),
          tier: "public",
          healthStatus: "healthy",
          healthReasons: [],
          licenseShareAlike: lamp.licenseShareAlike,
          licenseAddl: [],
          currentSourceSpineSha256: lamp.sourceDigest,
          reviewedSourceSpineSha256: lamp.sourceDigest,
          aliases: [],
        })
        .onConflictDoUpdate({
          target: [schema.assetRegistry.assetType, schema.assetRegistry.manifestKey],
          set: live,
        });
    });

    async function person(over: Partial<typeof schema.players.$inferInsert> = {}) {
      serial += 1;
      const email = `props-${serial}@example.test`;
      const [player] = await db
        .insert(schema.players)
        .values({
          authentikSub: `props-${serial}`,
          email,
          displayName: `Props ${serial}`,
          gameUserUuid: email,
          ...over,
        })
        .returning();
      return player!;
    }
    const home = (ownerId: string | null) => ({
      id: "home",
      name: "Home",
      x: 320,
      y: 320,
      width: 320,
      height: 320,
      properties: [{ id: "p", type: "personalAreaPropertyData", ownerId }],
    });
    const old = {
      x: 0,
      y: 0,
      properties: [],
      prefabRef: { collectionName: "World Props", id: lamp.manifestKey },
    };
    const open = (file: object) => {
      const storage = mapStorage(ROOM, file);
      const props = createRoomProps(db, config, manifest, storage.fetchImpl);
      return { storage, change: props.change };
    };
    const put = (x: number, y: number, prefab = lamp.manifestKey): PropChange => ({
      do: "place",
      prefab,
      x,
      y,
    });

    it("lets staff place, move, remove and undo anywhere, and marks what is theirs", async () => {
      const staff = await person({ isStaff: true });
      const { storage, change } = open({ areas: [], entities: { old } });
      const { id } = await change(staff, ROOM, put(64, 96));
      expect(storage.file().entities[id]).toMatchObject({
        x: 64,
        y: 96,
        prefabRef: { collectionName: "World Props", id: lamp.manifestKey },
      });
      expect(storage.file().vendor.manytowns.staffPlacedEntityIds).toEqual([id]);

      await change(staff, ROOM, { do: "move", id, x: 128, y: 96 });
      expect(storage.file().entities[id].x).toBe(128);
      await change(staff, ROOM, { do: "remove", id: "old" });
      expect(Object.keys(storage.file().entities)).toEqual([id]);

      expect(await change(staff, ROOM, { do: "undo" })).toMatchObject({ canUndo: true });
      expect(storage.file().entities.old).toEqual(old);
      await change(staff, ROOM, { do: "undo" });
      expect(storage.file().entities[id].x).toBe(64);
      expect(await change(staff, ROOM, { do: "undo" })).toMatchObject({ canUndo: false });
      expect(storage.file()).toMatchObject({
        entities: { old },
        vendor: { manytowns: { staffPlacedEntityIds: [] } },
      });
      await expect(change(staff, ROOM, { do: "undo" })).rejects.toThrow("nothing left");
    });

    it("keeps a player inside their own home", async () => {
      const ana = await person();
      const other = await person();
      const { storage, change } = open({
        areas: [home(ana.gameUserUuid)],
        entities: { old, inside: { ...old, x: 352, y: 352 } },
      });
      const { id } = await change(ana, ROOM, put(320, 320));
      expect(storage.file().vendor).toBeUndefined();

      // Two tiles high: its foot would stick out below.
      await expect(change(ana, ROOM, put(320, 608))).rejects.toThrow("outside your home");
      await expect(change(ana, ROOM, put(0, 0))).rejects.toThrow("outside your home");
      await expect(change(ana, ROOM, { do: "move", id, x: 0, y: 0 })).rejects.toThrow("outside");
      // Nor pull in, or take away, what stands elsewhere.
      await expect(change(ana, ROOM, { do: "move", id: "old", x: 320, y: 320 })).rejects.toThrow(
        "isn't in your home",
      );
      await expect(change(ana, ROOM, { do: "remove", id: "old" })).rejects.toThrow("isn't in");
      for (const what of [put(320, 320), { do: "remove", id } as const]) {
        await expect(change(other, ROOM, what)).rejects.toMatchObject({ status: 403 });
      }
      await change(ana, ROOM, { do: "remove", id: "inside" });
      expect(Object.keys(storage.file().entities).sort()).toEqual([id, "old"].sort());
    });

    it("lets a shelf stand against the back wall, by its foot, and not over a neighbor's floor", async () => {
      const ana = await person();
      const mine = home(ana.gameUserUuid);
      const { storage, change } = open({ areas: [mine], entities: {} });
      // One tile of it is its foot, the other rises over the wall.
      const { id } = await change(ana, ROOM, put(320, 288));
      await expect(change(ana, ROOM, put(320, 280))).rejects.toThrow("outside your home");
      await change(ana, ROOM, { do: "move", id, x: 352, y: 288 });
      await change(ana, ROOM, { do: "remove", id });
      await change(ana, ROOM, { do: "undo" });
      expect(storage.file().entities[id]).toMatchObject({ x: 352, y: 288 });

      const above = { ...home("someone"), id: "2", y: 0 };
      const two = open({ areas: [mine, above], entities: {} });
      await expect(two.change(ana, ROOM, put(320, 288))).rejects.toThrow("outside your home");
      await two.change(ana, ROOM, put(320, 320));
    });

    it("gives nobody an empty home, nor one that lies inside another", async () => {
      const ana = await person();
      const empty = open({ areas: [home(null)], entities: {} });
      await expect(empty.change(ana, ROOM, put(320, 320))).rejects.toMatchObject({ status: 403 });
      const mine = home(ana.gameUserUuid);
      const two = open({ areas: [mine, { ...home("someone"), id: "2" }], entities: {} });
      await expect(two.change(ana, ROOM, put(320, 320))).rejects.toMatchObject({ status: 403 });
    });

    it("holds 300 props in a home, without counting what staff put there", async () => {
      const ana = await person();
      const inside = { ...old, x: 352, y: 352 };
      const names = Array.from({ length: 300 }, (_, i) => `e${i}`);
      const file = {
        areas: [home(ana.gameUserUuid)],
        entities: Object.fromEntries(names.map((name) => [name, inside])),
      };
      await expect(open(file).change(ana, ROOM, put(320, 320))).rejects.toThrow("home is full");
      const vendor = { manytowns: { voiceMode: "roomSpatial", staffPlacedEntityIds: ["e0"] } };
      const { storage, change } = open({ ...file, vendor });
      await change(ana, ROOM, put(320, 320));
      expect(storage.file().vendor).toEqual(vendor);
    });

    it("refuses what isn't in the list, or was taken off it", async () => {
      const staff = await person({ isStaff: true });
      const { change } = open({ areas: [], entities: {} });
      await expect(change(staff, ROOM, put(0, 0, "basic office desk"))).rejects.toThrow("placed");
      await db
        .update(schema.assetRegistry)
        .set({ availabilityState: "disabled" })
        .where(eq(schema.assetRegistry.manifestKey, lamp.manifestKey));
      await expect(change(staff, ROOM, put(0, 0))).rejects.toMatchObject({ status: 403 });
    });

    it("tries again when the room changed meanwhile, and never undoes somebody else's change", async () => {
      const staff = await person({ isGm: true });
      const { storage, change } = open({ areas: [], entities: { old } });
      await change(staff, ROOM, { do: "move", id: "old", x: 32, y: 0 });
      storage.state.meanwhile = (file) => (file.entities.old.y = 64);
      await change(staff, ROOM, { do: "move", id: "old", x: 96, y: 96 });
      expect(storage.file().entities.old).toMatchObject({ x: 96, y: 96 });

      storage.file().entities.old.x = 320;
      await expect(change(staff, ROOM, { do: "undo" })).rejects.toThrow("changed that prop since");
      expect(storage.file().entities.old.x).toBe(320);

      storage.state.refuseNext = 3;
      await expect(change(staff, ROOM, { do: "remove", id: "old" })).rejects.toMatchObject({
        status: 503,
      });
      await change(staff, ROOM, { do: "remove", id: "old" });
      await expect(change(staff, ROOM, { do: "remove", id: "old" })).rejects.toThrow("already");
    });

    it("makes changes that come at once one by one", async () => {
      const staff = await person({ isStaff: true });
      const { storage, change } = open({ areas: [], entities: {} });
      await Promise.all([0, 32, 64, 96, 128].map((x) => change(staff, ROOM, put(x, 0))));
      expect(Object.keys(storage.file().entities)).toHaveLength(5);
      expect(storage.file().vendor.manytowns.staffPlacedEntityIds).toHaveLength(5);
    });

    it("reads only a change it knows", () => {
      const good = { do: "move", id: "a", x: 1, y: 2 };
      expect(readPropChange({ ...good, more: 1 })).toEqual(good);
      for (const bad of [
        null,
        [],
        {},
        { do: "move", id: "a", x: 1.5, y: 2 },
        { do: "move", id: "a", x: 1, y: Infinity },
        { do: "place", prefab: "", x: 1, y: 2 },
        { do: "remove", id: 7 },
        { do: "burn", id: "a" },
      ])
        expect(readPropChange(bad)).toBeNull();
    });

    it("answers only somebody who is in a room", async () => {
      const ana = await person();
      const post = (token: string | undefined, payload: object) =>
        app.inject({
          method: "POST",
          url: "/editor-assets/room-props",
          headers: token ? { "x-room-token": token } : {},
          payload,
        });
      const token = (roomId?: string) =>
        signRoomToken(ana.email!, config.roomTokenSecret, Date.now(), undefined, { roomId });
      expect((await post(undefined, { do: "undo" })).statusCode).toBe(401);
      expect((await post(token(), { do: "undo" })).statusCode).toBe(400);
      expect((await post(token(ROOM), { do: "x" })).statusCode).toBe(400);
    });
  });
}
