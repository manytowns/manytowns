/** Town life with no game at all: doors, papers, plot cards, tables, NPCs and calling a Guide. */
import { schema } from "@manytowns/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { GuideView } from "../src/chat/rp-guide.ts";
import type { NpcAnswer, NpcHere } from "../src/chat/rp-npc.ts";
import { NO_GAME } from "../src/game/game.ts";
import { moderationRoomUrl } from "../src/routes/chat.ts";
import { signRoomToken } from "../src/room-token.ts";
import { createReadyCharacter } from "./support/api-fixtures.ts";
import { app, config, db, startApiHarness, stopApiHarness } from "./support/api-harness.ts";

const ROOM = "maps/square.wam";
const roomUrl = () => moderationRoomUrl(ROOM, config)!;

describe("town life with no game", () => {
  beforeAll(() => startApiHarness(NO_GAME), 60_000);
  afterAll(stopApiHarness);

  it("starts without installing a playable plan or a greeter", async () => {
    expect(await db.select().from(schema.mapPlans)).toEqual([]);
    expect(await db.select().from(schema.npcRuntimes)).toEqual([]);
  });

  async function person(name: string, over: object = {}) {
    const email = `${name.toLowerCase()}@example.test`;
    const [player] = await db
      .insert(schema.players)
      .values({ authentikSub: name, email, displayName: name, ...over })
      .returning();
    const character = await createReadyCharacter(player!.id, name);
    await db
      .insert(schema.playerRoomPresence)
      .values({ playerId: player!.id, roomUrl: roomUrl(), lastAccessAt: new Date() });
    return { id: player!.id, email, character };
  }
  type Person = Awaited<ReturnType<typeof person>>;
  const call = async <T>(who: Person, path: string, payload?: object) => {
    const token = signRoomToken(who.email, config.roomTokenSecret, Date.now(), undefined, {
      roomId: ROOM,
    });
    const answer = await app.inject({
      method: payload ? "POST" : "GET",
      url: `/chat/${path}`,
      ...(payload && { payload }),
      headers: { "x-room-token": token },
    });
    return { status: answer.statusCode, ...answer.json<T>() };
  };

  it("serves every page with a module the engine has", async () => {
    for (const path of ["guide", "cards", "papers", "papers/desk", "npc", "game-table", "keys"]) {
      const page = await app.inject(`/chat/${path}`);
      expect(page.statusCode, path).toBe(200);
      const modules = [...page.body.matchAll(/\/chat\/mod\/[\w-]+\.js/gu)].map(([url]) => url);
      expect(modules.length, path).toBeGreaterThan(0);
      for (const url of new Set(modules)) {
        expect((await app.inject(url)).statusCode, `${path}: ${url}`).toBe(200);
      }
    }
  });

  it("takes a call for a Guide, from the first press until it is done", async () => {
    const [player, guide] = [await person("Ada"), await person("Bo", { isStaff: true })];
    await call(player, "guide", { do: "call", why: "rules" });
    const seen = await call<GuideView>(guide, "guide.json");
    expect(seen.calls).toMatchObject([{ why: "rules", by: "Ada", takenBy: null }]);
    const { id } = seen.calls![0]!;
    await call(guide, "guide", { do: "take", call: id });
    expect((await call<GuideView>(player, "guide.json")).mine).toMatchObject({ taken: true });
    await call(guide, "guide", { do: "done", call: id });
    expect((await call<GuideView>(player, "guide.json")).mine).toBeNull();
    expect((await call<GuideView>(guide, "guide.json")).calls).toEqual([]);
  });

  it("lets staff be somebody passing through, keep them, and come back", async () => {
    const gm = await person("Cy", { isStaff: true, isGm: true });
    const list = await call<NpcAnswer>(gm, "npc.json");
    expect(list.npcs).toMatchObject([{ name: "Passer-by", invents: true, card: null }]);
    const [passer] = list.npcs;
    const own = { x: 32, y: 32 };
    const step = { npc: passer!.id, character: list.offer!.character, own, at: null };
    expect(await call(gm, "npc/in", step)).toMatchObject({ status: 200 });
    const here = await call<NpcHere>(gm, "npc/here", {});
    // The map script reads who wears what, in a game without disguises too.
    expect(here).toMatchObject({ face: { id: null, canDisguise: false } });
    expect(here).toMatchObject({ playing: { name: list.offer!.name }, arrive: own, go: null });
    expect(await call(gm, "npc/keep", {})).toMatchObject({
      done: `${list.offer!.name} is in town folk now, with the same face.`,
    });
    expect((await call(gm, "npc/out", {})).status).toBe(200);
    expect(await call(gm, "npc/keep", {})).toMatchObject({
      message: "Step into a passer-by first, then keep them.",
    });
    // What only a game has isn't there.
    expect((await app.inject({ method: "POST", url: "/chat/npc/died" })).statusCode).toBe(404);
  });

  it("writes a letter and reads it", async () => {
    const writer = await person("Di");
    const made = await call<{ paper: { id: string } }>(writer, "papers/act", {
      ...{ do: "write", text: "Meet me at the well.", outside: "To me", signed: "Di" },
      ...{ sheet: "kraft", hand: "caveat", seal: { wax: 2, mark: 4 } },
    });
    expect(made).toMatchObject({ status: 200 });
    await call(writer, "papers/act", { do: "break", paper: made.paper.id });
    expect(await call(writer, `papers/one.json?paper=${made.paper.id}`)).toMatchObject({
      text: "Meet me at the well.",
    });
  });

  it("opens a door to whoever has a key", async () => {
    const [holder, other] = [await person("Ed"), await person("Flo")];
    const [door] = await db
      .insert(schema.doors)
      .values({ name: "The shed", roomPath: ROOM, areaName: "shed", targetPath: "maps/shed.wam" })
      .returning();
    await db
      .insert(schema.doorPeople)
      .values({ doorId: door!.id, characterId: holder.character.id, role: "key" });
    expect(await call(holder, "doors/try", { area: door!.areaName })).toMatchObject({
      state: "open",
    });
    expect(await call(other, "doors/try", { area: door!.areaName })).toMatchObject({
      state: "locked",
    });
  });
});
